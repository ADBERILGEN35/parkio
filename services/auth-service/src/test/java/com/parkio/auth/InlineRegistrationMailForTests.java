package com.parkio.auth;

import com.parkio.auth.application.AuthApplicationService;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.context.EnvironmentAware;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/**
 * Test support, picked up by every Spring test: registration mail is sent on the caller's thread, as before S5, so
 * a test can read the link right after registering. The production hand-over after the response is covered by
 * {@code AuthApplicationServiceTest.everyRegistrationPathHandsItsMailToTheDispatchExecutor}, and
 * {@code AccountExistenceTimingPostgresIT} measures with the real executor
 * ({@code parkio.test.registration-mail-after-response=true}).
 */
@Component
class InlineRegistrationMailForTests implements BeanPostProcessor, EnvironmentAware {

    private boolean afterResponse;

    @Override
    public void setEnvironment(Environment environment) {
        afterResponse = environment.getProperty("parkio.test.registration-mail-after-response", Boolean.class, false);
    }

    @Override
    public Object postProcessAfterInitialization(Object bean, String beanName) {
        if (!afterResponse && bean instanceof AuthApplicationService service) {
            service.useRegistrationMailDispatch(Runnable::run);
        }
        return bean;
    }
}
