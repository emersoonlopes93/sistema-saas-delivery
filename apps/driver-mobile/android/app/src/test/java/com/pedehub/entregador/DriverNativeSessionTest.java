package com.pedehub.entregador;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.Test;

public class DriverNativeSessionTest {
    private static String fake(String session, String subject) {
        return "x."+Base64.getUrlEncoder().withoutPadding().encodeToString(
            ("{\"session_id\":\""+session+"\",\"sub\":\""+subject+"\"}").getBytes(StandardCharsets.UTF_8))+".x";
    }
    @Test public void refreshKeepsSameAuthSessionAndDriver() throws Exception {
        DriverNativeSession.requireSameSession(fake("s1","driver1"),fake("s1","driver1"));
    }
    @Test(expected=DriverNativeSession.Ended.class)
    public void refusesAnotherSession() throws Exception {
        DriverNativeSession.requireSameSession(fake("s1","driver1"),fake("s2","driver1"));
    }
    @Test(expected=DriverNativeSession.Ended.class)
    public void refusesAnotherDriver() throws Exception {
        DriverNativeSession.requireSameSession(fake("s1","driver1"),fake("s1","driver2"));
    }
}
