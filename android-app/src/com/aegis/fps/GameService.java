package com.aegis.fps;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

/** Owns the LAN server and keeps it running while the game is open in Chrome. */
public class GameService extends Service {
    private static final int PORT = 3005;
    private static final int NOTIFICATION_ID = 1;
    private static final String CHANNEL = "server";
    private static AegisLanServer server;

    /** Starts the server if needed and returns its port, or 0 if it could not start. */
    static synchronized int ensureServer(Context context) {
        if (server != null) return server.getPort();
        for (int port : new int[] {PORT, 0}) {
            AegisLanServer candidate = new AegisLanServer(port, context.getApplicationContext().getAssets());
            try {
                candidate.start();
                server = candidate;
                return server.getPort();
            } catch (Exception ignored) {
                candidate.stop();
            }
        }
        return 0;
    }

    static synchronized void stopServer() {
        if (server != null) server.stop();
        server = null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "خادم اللعبة", NotificationManager.IMPORTANCE_LOW);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
            builder = new Notification.Builder(this, CHANNEL);
        } else {
            builder = new Notification.Builder(this);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        startForeground(NOTIFICATION_ID, builder
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle("إيجيس FPS")
                .setContentText("خادم اللعبة يعمل")
                .setContentIntent(open)
                .setOngoing(true)
                .build());
        ensureServer(this);
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        stopServer();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
