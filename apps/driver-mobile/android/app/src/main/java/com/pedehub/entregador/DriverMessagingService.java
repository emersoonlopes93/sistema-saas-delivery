package com.pedehub.entregador;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

public class DriverMessagingService extends FirebaseMessagingService {
    @Override
    public void onMessageReceived(RemoteMessage remoteMessage) {
        DriverNotificationDisplay.show(getApplicationContext(), remoteMessage.getData());
    }
}
