#!/usr/bin/env python3
"""A merged migration stays as it is, and a new one does not hold a whole table without a limit and a word about the
table's size.

Flyway keeps a checksum of every migration that a database has run. When the file has changed, is gone or has another
name, the service does not start there any more. So a versioned migration that the base has is refused as soon as it
differs in more than its line ends and a byte order mark, which the checksum leaves out. A migration that only the
branch has stays changeable. A file that no database can have run, because PostgreSQL refuses it for example, has to be
corrected in place, since no later migration runs before it. That passes when the change brings a comment that says
"No database has run this" and why; the file is then read like a new one.

Flyway runs the migrations while a service starts, after its old container has stopped. As long as a statement reads
or rewrites a whole table the service is not there, and about four minutes after its start the container counts as
unhealthy. The statement also has to wait first for whoever has the table open, such as a backup. This check reads
the migrations that a branch adds and refuses these statements on a table that exists already:

  - CREATE INDEX
  - ALTER COLUMN ... TYPE and SET NOT NULL
  - ADD CHECK and ADD FOREIGN KEY without NOT VALID, and VALIDATE CONSTRAINT in the migration that adds the
    constraint: the lock of the first statement stays until the migration ends
  - ADD UNIQUE, PRIMARY KEY and EXCLUDE without USING INDEX
  - ADD COLUMN with CHECK, UNIQUE, with REFERENCES and a default, or with a value that differs from row to row
  - UPDATE and DELETE in a migration that has altered the table before: its lock stays as well

They pass when a lock_timeout other than 0 is set before the table is locked and a comment names the table together
with its size, or with the time that the statement takes. The check only looks for words: whether the comment is true,
and the time is short enough, is for the reviewer to judge. A table that the branch creates itself needs neither:
nobody uses it yet.

CREATE, DROP and REINDEX ... CONCURRENTLY are refused whatever stands beside them. CREATE INDEX CONCURRENTLY waits for
the transaction that holds Flyway's default lock, so the start of the service never ends, and after a kill an index
stays that is not valid. DROP INDEX does without, and REINDEX fails inside Flyway's transaction.

Not seen:
  - SQL in a string or in a function: EXECUTE, DO '...', a function that the migration defines and calls
  - what the text does not tell: a new column of a domain that has a check, PRIMARY KEY USING INDEX on a column that
    may be null, CREATE TABLE IF NOT EXISTS of a table that exists (it counts as new)
  - TRUNCATE, LOCK TABLE, REINDEX, CLUSTER, REFRESH MATERIALIZED VIEW, SET LOGGED or UNLOGGED, ATTACH PARTITION and
    ALTER DOMAIN
  - an UPDATE or DELETE without an ALTER TABLE before it: it holds the rows and not the table
  - other long statements after an ALTER TABLE, such as INSERT ... SELECT, and an UPDATE after RENAME TO
  - whether a database has run a migration that the branch corrects: the comment is for the reviewer to judge

Usage: check_migration_locks.py [BASE]   (default origin/api; exit 1 lists every finding, 2: it could not look)
"""
from __future__ import annotations

import re
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ":(glob)services/*/src/main/resources/db/migration/**/*.sql"
HELP = """\
Each of them holds a whole table while the service starts. Say in a comment how large the table is, or how long the
statement takes, and limit the wait for the lock before the first statement that needs it:
    -- parking_spots has about 3,000 rows; the build takes less than a second.
    SELECT set_config('lock_timeout', '5s', true);
V47 and V60 of parking-service are examples. Or take a form that holds the table only for a moment: NOT VALID, and
VALIDATE CONSTRAINT in a later migration; an UPDATE in a migration of its own.
"""
NO_PLACE = "does not belong in a migration"
CONCURRENTLY_HELP = """\
CREATE INDEX CONCURRENTLY waits for every open transaction, with Flyway's default lock also for Flyway's own: the
service never starts. After a kill an index that is not valid stays, and IF NOT EXISTS takes it for the finished one.
An operator builds the index before the release; the migration has CREATE INDEX IF NOT EXISTS and a DO block that
refuses an index that is not valid, as V23 of notification-service. DROP INDEX needs its lock only for a moment and
does without as well.
"""

MERGED = "has it already"
MERGED_HELP = """\
A database that has run a migration keeps its checksum. After a change to the file, a new name or its removal, the
service does not start there any more. Leave the file as it is and make the change in a new migration.
Only a file that no database can have run is corrected in place. Say so in a comment that comes with the change:
    -- No database has run this: PostgreSQL refused the file, which was UTF-16.
To take such a migration out, keep the file with this comment and SELECT 1;
"""

FLAGS = re.IGNORECASE | re.DOTALL
NAME = r'(?:"[^"]+"|\w+)'
TABLE = rf"(?:{NAME}\s*\.\s*)?(?P<table>{NAME})"

# A comment, a string, a quoted name or the start of a dollar-quoted text.
LEXEME = re.compile(r"""--[^\n]*|/\*|(?<!\w)E'(?:[^'\\]|\\.|'')*'|'(?:[^']|'')*'|"[^"]*"|(?<![\w$])\$(?:[a-z_]\w*)?\$""",
                    FLAGS)
CREATED = re.compile(rf"\bCREATE\s+(?:(?:GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED)\s+)*(?:TABLE|MATERIALIZED\s+VIEW)\s+"
                     rf"(?:IF\s+NOT\s+EXISTS\s+)?{TABLE}", FLAGS)
INDEX = re.compile(rf"\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)(?:IF\s+NOT\s+EXISTS\s+)?(?:{NAME}\s+)?ON\s+"
                   rf"(?:ONLY\s+)?{TABLE}", FLAGS)
CONCURRENTLY = re.compile(r"\b(?:(?:CREATE|DROP)\s+(?:UNIQUE\s+)?INDEX\s+|REINDEX\b[^;]*?\b)CONCURRENTLY\b\)?", FLAGS)
ALTER = re.compile(rf"\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?{TABLE}\s+(?:\*\s*)?(?P<actions>.*)", FLAGS)
ROWS = re.compile(rf"\b(?P<verb>UPDATE|DELETE\s+FROM)\s+(?:ONLY\s+)?{TABLE}", FLAGS)

CONSTRAINT = rf"ADD\s+(?:CONSTRAINT\s+(?P<added>{NAME})\s+)?"
ALTER_COLUMN = rf"ALTER\s+(?:COLUMN\s+)?(?!COLUMN\b){NAME}\s+"
ADD_COLUMN = (rf"ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"
              rf"(?!(?:COLUMN|IF|CONSTRAINT|CHECK|FOREIGN|UNIQUE|PRIMARY|EXCLUDE)\b){NAME}\s.*")
# now() gives every row the same value. Any other function may give each row its own; a type after :: is no function.
SAME_FOR_ALL = r"(?:now|(?:statement_|transaction_|current_|local)timestamp)"
VALUE_PER_ROW = (r"(?:\bSTORED\b|\bAS\s+IDENTITY\b|\b(?:big|small)?serial\d?\b"
                 rf"|\bDEFAULT\b.*(?<!::)\b(?!{SAME_FOR_ALL}\b)\w+\s*\()")
NOT_VALID = r"\bNOT\s+VALID\b"
# The first form that fits an action of ALTER TABLE names it. PostgreSQL 16 reads or rewrites the table for each.
FORMS = tuple((re.compile(pattern, FLAGS), form) for pattern, form in (
    (ALTER_COLUMN + r"(?:SET\s+DATA\s+)?TYPE\b", "ALTER COLUMN ... TYPE"),
    (ALTER_COLUMN + r"SET\s+NOT\s+NULL\b", "SET NOT NULL"),
    (CONSTRAINT + rf"CHECK\b(?!.*{NOT_VALID})", "CHECK"),
    (CONSTRAINT + rf"FOREIGN\s+KEY\b(?!.*{NOT_VALID})", "FOREIGN KEY"),
    (CONSTRAINT + r"UNIQUE\b(?!\s+USING\s+INDEX\b)", "UNIQUE"),
    (CONSTRAINT + r"PRIMARY\s+KEY\b(?!\s+USING\s+INDEX\b)", "PRIMARY KEY"),
    (CONSTRAINT + r"EXCLUDE\b", "EXCLUDE"),
    (ADD_COLUMN + r"\bCHECK\s*\(", "ADD COLUMN with CHECK"),
    (ADD_COLUMN + r"\b(?:UNIQUE|PRIMARY\s+KEY)\b", "ADD COLUMN with UNIQUE"),
    (rf"(?=.*\bREFERENCES\b){ADD_COLUMN}\bDEFAULT\b", "ADD COLUMN with REFERENCES and DEFAULT"),
    (ADD_COLUMN + VALUE_PER_ROW, "ADD COLUMN with a new value"),
))
ADDED_NOT_VALID = re.compile(rf"{CONSTRAINT}(?:CHECK|FOREIGN)\b.*{NOT_VALID}", FLAGS)
VALIDATE = re.compile(rf"VALIDATE\s+CONSTRAINT\s+(?P<name>{NAME})", FLAGS)

LIMIT = re.compile(r"""set_config\s*\(\s*'lock_timeout'\s*,\s*'([^']*)'|SET\s+(?:SESSION\s+|LOCAL\s+)?lock_timeout\s*"""
                   r"""(?:=|TO\b)\s*'?([\w.]+)|RESET\s+(?:lock_timeout|ALL)\b""", FLAGS)
# The limit and its value in a comment: a time as well, but not the one that the statement takes.
TIME = r"\d[\d.]*\s*(?:ms|s|secs?|seconds?|mins?|minutes?)\b"
LIMIT_NOTE = re.compile(rf"(?:{TIME}\s+)?\block_timeout\b(?:[^\w.,;]+(?:of|is|set|to|at)\b)*(?:[^\w.,;]*{TIME})?",
                        FLAGS)
# What a comment can say about the size of a table, or about what reading it costs.
SIZE = re.compile("|".join((
    r"\b(?:empty|tiny|small|large|sizes?|few|handful|tens|dozens|hundreds?|thousands?|millions?)\b",
    r"\bone\s+row\b|\ba\s+row\s+(?:per|for)\b|\b(?:(?:has|have|holds?)\s+no|zero)\s+(?:rows|data)\b",
    r"\d\s*(?:k\s+)?(?:\w+\s+){0,2}(?:rows?|records?|entries)\b",
    rf"{TIME}|\b(?:(?:milli)?seconds|minutes)\b|\d\s*(?:days|hours|weeks|months|kB|MB|GB)\b",
    r"\b(?:than|under|within|about|half)\s+a\s+second\b",
    r"\breads?\s+(?:\w+\s+){0,3}once\b",
    r"\bcatalog(?:ue)?\b|\breads?\s+no(?:thing|\s+rows?)\b|\b(?:not|without)\s+read(?:ing)?\b",
)), FLAGS)

NEVER_RUN = re.compile(r"\bno\s+database\s+has\s+run\s+(?:this|it)\b", FLAGS)


def blank(text: str) -> str:
    """Spaces in the place of a text, on the same lines."""
    return re.sub(r"[^\n]", " ", text)


def comment_end(sql: str, start: int) -> int:
    """Where the block comment ends that starts here; PostgreSQL nests them."""
    depth = 0
    for mark in re.compile(r"/\*|\*/").finditer(sql, start):
        depth += 1 if mark[0] == "/*" else -1
        if depth == 0:
            return mark.end()
    return len(sql)


def split(sql: str) -> tuple[str, str]:
    """The statements and the comments, as two texts in which every character keeps its place.

    Strings and the bodies of functions are in neither. The body of a DO block runs with the migration, so it is read.
    """
    code, notes, pos = "", "", 0
    while found := LEXEME.search(sql, pos):
        start, end, token = found.start(), found.end(), found[0]
        code += sql[pos:start]
        notes += blank(sql[pos:start])
        if token.startswith("--"):
            code += blank(token)
            notes += "  " + token[2:]
        elif token == "/*":
            end = comment_end(sql, start)
            code += blank(sql[start:end])
            notes += re.sub(r"/\*|\*/", "  ", sql[start:end])
        elif token.startswith("$"):
            close = sql.find(token, end)
            body = sql[end:close] if close >= 0 else sql[end:]
            runs = re.search(r"\bDO(?:\s+LANGUAGE\s+\w+)?\s*$", code, FLAGS)
            inner = split(body) if runs else (blank(body), blank(body))
            end = min(len(sql), end + len(body) + len(token))
            code += blank(token) + inner[0] + blank(token)
            notes += blank(token) + inner[1] + blank(token)
        else:
            code += re.sub(r"[;,()\[\]]", "_", token) if token.startswith('"') else blank(token)
            notes += blank(token)
        pos = end
    return code + sql[pos:], notes + blank(sql[pos:])


def plain(name: str) -> str:
    return name[1:-1] if name.startswith('"') else name.lower()


def actions(text: str) -> Iterator[tuple[int, str]]:
    """The actions of one ALTER TABLE with their places: what stands between the commas outside brackets."""
    depth, start = 0, 0
    for i, char in enumerate(text + ","):
        depth += (char in "([") - (char in ")]")
        if char == "," and depth == 0:
            action = text[start:i]
            yield start + len(action) - len(action.lstrip()), action.strip()
            start = i + 1


def whole_table_statements(code: str) -> Iterator[tuple[int, int, str, str]]:
    """(place, place of the lock, table, form) of every statement that holds a whole table for long.

    A migration is one transaction: what an ALTER TABLE has locked stays locked for every statement after it.
    """
    altered: dict[str, int] = {}
    not_valid = set()
    for statement in re.finditer(r"[^;]+", code):
        for rows in ROWS.finditer(statement[0]):
            if (table := plain(rows["table"])) in altered:
                form = f"{rows['verb'].split()[0].upper()} after ALTER TABLE"
                yield statement.start() + rows.start(), altered[table], table, form
        if index := INDEX.search(statement[0]):
            place, table = statement.start() + index.start(), plain(index["table"])
            yield place, altered.get(table, place), table, "CREATE INDEX"
        if not (alter := ALTER.search(statement[0])):
            continue
        table = plain(alter["table"])
        locked = altered.setdefault(table, statement.start() + alter.start())
        for offset, action in actions(alter["actions"]):
            place = statement.start() + alter.start("actions") + offset
            form = next((name for pattern, name in FORMS if pattern.match(action)), None)
            if (added := ADDED_NOT_VALID.match(action)) and added["added"]:
                not_valid.add((table, plain(added["added"])))
            elif (validate := VALIDATE.match(action)) and (table, plain(validate["name"])) in not_valid:
                form = "VALIDATE CONSTRAINT"
            if form:
                yield place, locked, table, form


def limit_before(sql: str, code: str, place: int) -> bool:
    """Whether the last change of lock_timeout before this place set one."""
    limited = False
    for word in re.finditer(r"\b(?:set_config|SET|RESET)\b", code[:place], FLAGS):
        if change := LIMIT.match(sql, word.start()):
            limited = bool(re.search("[1-9]", change[1] or change[2] or ""))
    return limited


def names_size(notes: str, names: set[str]) -> bool:
    """Whether a paragraph of the comments names the table (any of these names) together with a size or a time."""
    wanted = re.compile(rf"(?<!\w)(?:{'|'.join(map(re.escape, names))})(?!\w)", FLAGS)
    paragraphs = (LIMIT_NOTE.sub(" ", " ".join(paragraph.split())) for paragraph in re.split(r"\n\s*\n", notes))
    return any(wanted.search(paragraph) and SIZE.search(paragraph) for paragraph in paragraphs)


def line_of(path: str, code: str, place: int) -> str:
    line = code.count("\n", 0, place) + 1
    return f"{path}:{line}"


def findings(files: dict[str, str]) -> list[str]:
    """What is wrong with these new migrations (path and text)."""
    read = {path: split(sql) for path, sql in files.items()}
    created: dict[str, set[str]] = {}
    for path, (code, _) in read.items():
        created.setdefault(path.split("/")[1], set()).update(plain(new["table"]) for new in CREATED.finditer(code))
    problems = []
    for path, (code, notes) in read.items():
        for found in CONCURRENTLY.finditer(code):
            problems.append(f"{line_of(path, code, found.start())}: {' '.join(found[0].upper().split())} {NO_PLACE}")
        held = [found for found in whole_table_statements(code) if found[2] not in created[path.split("/")[1]]]
        only_one = {"the table", "this table"} if len({table for _, _, table, _ in held}) == 1 else set()
        for place, locked, table, form in held:
            missing = []
            if not limit_before(files[path], code, locked):
                missing.append("no lock_timeout is set before the table is locked")
            if not names_size(notes, {table} | only_one):
                missing.append(f"no comment names {table} with its size")
            if missing:
                problems.append(f"{line_of(path, code, place)}: {form} on {table}: {' and '.join(missing)}")
    return problems


def git(root: Path, *args: str) -> bytes:
    return subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True).stdout


def listed(root: Path, *args: str) -> set[str]:
    """The migrations that this git command names."""
    return set(git(root, *args, "-z", "--", MIGRATIONS).decode("utf-8").split("\0")[:-1])


def added_migrations(root: Path, base: str) -> dict[str, str]:
    """The migrations of the working tree that the base does not have, committed or not."""
    names = listed(root, "diff", base, "--name-only", "--no-renames", "--diff-filter=A")
    names |= listed(root, "ls-files", "--others", "--exclude-standard")
    return {name: (root / name).read_text(encoding="utf-8") for name in sorted(names)}


def checksum_reads(raw: bytes) -> bytes:
    """What Flyway's checksum is made of: the lines without their ends and without a byte order mark."""
    return re.sub(rb"[\r\n]", b"", raw.removeprefix(b"\xef\xbb\xbf"))


def changed_migrations(root: Path, base: str) -> dict[str, tuple[bytes, bytes | None]]:
    """The versioned migrations of the base that differ in the working tree: their text before and after.

    A branch that is only behind the base has changed nothing, so the commit where it left the base counts as well.
    """
    left = git(root, "merge-base", base, "HEAD").decode().strip()
    names = listed(root, "diff", base, "--name-only", "--no-renames", "--diff-filter=a")
    names &= listed(root, "diff", left, "--name-only", "--no-renames")
    changes = {}
    for name in sorted(names):
        before, file = git(root, "show", f"{base}:{name}"), root / name
        after = file.read_bytes() if file.is_file() else None
        if file.name.startswith("V") and (after is None or checksum_reads(before) != checksum_reads(after)):
            changes[name] = before, after
    return changes


def corrected(before: bytes, after: bytes | None) -> bool:
    """Whether the change brings a comment of its own that no database has run the migration."""
    said = [len(NEVER_RUN.findall(split((text or b"").decode("utf-8", "replace"))[1])) for text in (before, after)]
    return said[1] > said[0]


def advice(problem: str) -> str:
    helps = {NO_PLACE: CONCURRENTLY_HELP, MERGED: MERGED_HELP}
    return next((text for end, text in helps.items() if problem.endswith(end)), HELP)


def main(argv: list[str], root: Path = ROOT) -> int:
    if len(argv) > 1:
        print(__doc__.strip().splitlines()[-1], file=sys.stderr)
        return 2
    base = argv[0] if argv else "origin/api"
    try:
        files, changed = added_migrations(root, base), changed_migrations(root, base)
    except subprocess.CalledProcessError as error:
        print(f"Cannot compare with {base}: {error.stderr.decode(errors='replace').strip()}", file=sys.stderr)
        return 2
    corrections = {name: after.decode("utf-8") for name, (before, after) in changed.items() if corrected(before, after)}
    problems = [f"{name}: {'removed or renamed' if after is None else 'changed'}, and {base} {MERGED}"
                for name, (_, after) in changed.items() if name not in corrections]
    problems += findings(files | corrections)
    if problems:
        print("Migration check FAILED:", *problems, sep="\n  ")
        print(*dict.fromkeys(map(advice, problems)), "See docs/operations/database-migration-policy.md.", sep="")
        return 1
    for name in corrections:
        print(f"{name}: corrected in place; its comment says that no database has run it.")
    print(f"Migration check passed: {len(files)} new migration(s) since {base}.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
