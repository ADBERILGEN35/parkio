-- Registration used to name a new profile after its e-mail address: the part before the first '@'
-- (the whole address when there is none or it comes first), cut to 50 characters, or 'user' when shorter
-- than 2 characters. Any signed-in user can read that name on the public profile. New profiles get a
-- neutral name instead: 'Sürücü ' (or 'Driver ' when the preferred locale is English) and the first 4
-- characters of the auth user id, upper-cased.
--
-- This gives the same neutral name to every profile whose name is still exactly what that rule produced
-- from the profile's own e-mail address. Names typed by a user, and profiles without an e-mail address,
-- are left alone. Running it again changes nothing.
UPDATE user_profiles p
SET display_name = CASE
                       WHEN EXISTS (SELECT 1
                                    FROM user_preferences up
                                    WHERE up.user_profile_id = p.id
                                      AND up.preferred_locale = 'en')
                           THEN 'Driver '
                       ELSE 'Sürücü '
                   END || upper(substr(replace(p.auth_user_id::text, '-', ''), 1, 4)),
    version = p.version + 1,
    updated_at = now()
FROM (SELECT id,
             CASE
                 WHEN position('@' IN btrim(email)) > 1
                     THEN substr(btrim(email), 1, position('@' IN btrim(email)) - 1)
                 ELSE btrim(email)
             END AS local_part
      FROM user_profiles
      WHERE email IS NOT NULL) derived
WHERE derived.id = p.id
  AND p.display_name = CASE
                           WHEN char_length(derived.local_part) < 2 THEN 'user'
                           ELSE left(derived.local_part, 50)
                       END;
