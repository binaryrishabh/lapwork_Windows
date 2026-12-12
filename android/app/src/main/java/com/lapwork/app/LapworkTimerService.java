package com.lapwork.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

public class LapworkTimerService extends Service {
    public static final String CHANNEL_ID = "lapwork_timer_channel";
    public static final int NOTIFICATION_ID = 1001;

    public static final String ACTION_UPDATE = "com.lapwork.app.ACTION_TIMER_UPDATE";
    public static final String ACTION_STOP = "com.lapwork.app.ACTION_TIMER_STOP";

    public static final String EXTRA_STATUS = "status";
    public static final String EXTRA_LECTURE_NAME = "lectureName";
    public static final String EXTRA_SUBJECT = "subject";
    public static final String EXTRA_STARTED_AT_EPOCH_MS = "startedAtEpochMs";
    public static final String EXTRA_ACCUMULATED_MS = "accumulatedMs";

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Study Timer",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Ongoing GATE study session timer");
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.setShowBadge(false);

            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stopForegroundAndSelf();
            return START_NOT_STICKY;
        }

        String status = intent.getStringExtra(EXTRA_STATUS);
        if (status == null || "idle".equals(status)) {
            stopForegroundAndSelf();
            return START_NOT_STICKY;
        }

        String lectureName = intent.getStringExtra(EXTRA_LECTURE_NAME);
        String subject = intent.getStringExtra(EXTRA_SUBJECT);
        long startedAtEpochMs = intent.getLongExtra(EXTRA_STARTED_AT_EPOCH_MS, 0L);
        long accumulatedMs = intent.getLongExtra(EXTRA_ACCUMULATED_MS, 0L);

        String safeSubject = (subject != null && !subject.trim().isEmpty()) ? subject.trim() : "General";
        String safeLecture = (lectureName != null && !lectureName.trim().isEmpty()) ? lectureName.trim() : "Study Session";
        String title = "[" + safeSubject + "] " + safeLecture;

        boolean isRunning = "running".equals(status);
        String body = isRunning ? "Studying · Tap to open Lapwork" : "Paused · Tap to open Lapwork";

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPendingIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(getApplicationInfo().icon)
            .setContentTitle(title)
            .setContentText(body)
            .setContentIntent(contentPendingIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setPriority(NotificationCompat.PRIORITY_LOW);

        if (isRunning) {
            long segmentDelta = startedAtEpochMs > 0
                ? Math.max(0L, System.currentTimeMillis() - startedAtEpochMs)
                : 0L;
            long totalElapsedMs = Math.max(0L, accumulatedMs + segmentDelta);
            builder
                .setUsesChronometer(true)
                .setShowWhen(true)
                .setWhen(System.currentTimeMillis() - totalElapsedMs);
        } else {
            builder
                .setUsesChronometer(false)
                .setShowWhen(false);
        }

        Notification notification = builder.build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }

        return START_NOT_STICKY;
    }

    private void stopForegroundAndSelf() {
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
