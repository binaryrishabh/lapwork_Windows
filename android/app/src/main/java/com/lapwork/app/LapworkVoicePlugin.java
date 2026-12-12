package com.lapwork.app;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.Locale;

@CapacitorPlugin(
    name = "LapworkVoice",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class LapworkVoicePlugin extends Plugin {
    private static final String VOICE_EVENT = "voiceEvent";
    private static final long TTS_SAFETY_TIMEOUT_MS = 6000L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer speechRecognizer;
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private String pendingTtsText = null;

    private volatile boolean isListening = false;
    private volatile boolean isTtsSpeaking = false;
    private volatile boolean resumeListeningOnResume = false;
    private boolean askedNotificationPerm = false;
    private int consecutiveNoMatchCount = 0;

    private final Runnable restartRunnable = new Runnable() {
        @Override
        public void run() {
            if (isListening && !isTtsSpeaking) {
                startRecognizerSession();
            }
        }
    };

    private final Runnable ttsWatchdogRunnable = new Runnable() {
        @Override
        public void run() {
            if (isTtsSpeaking) {
                onTtsFinished();
            }
        }
    };

    @PluginMethod
    public void startListening(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermsCallback");
            return;
        }
        maybeRequestNotificationThenListen(call);
    }

    @PermissionCallback
    private void microphonePermsCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            maybeRequestNotificationThenListen(call);
        } else {
            emitError("PERMISSION_DENIED", "Microphone permission is required for voice commands.");
            emitStatus("off", null);
            call.reject("Microphone permission denied");
        }
    }

    private void maybeRequestNotificationThenListen(PluginCall call) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !askedNotificationPerm &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            askedNotificationPerm = true;
            requestPermissionForAlias("notifications", call, "listeningNotificationPermsCallback");
            return;
        }
        beginListening(call);
    }

    @PermissionCallback
    private void listeningNotificationPermsCallback(PluginCall call) {
        beginListening(call);
    }

    private void beginListening(PluginCall call) {
        mainHandler.post(() -> {
            if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
                String msg = "Speech recognition service unavailable on this device.";
                emitError("NO_RECOGNIZER", msg);
                emitStatus("error", null);
                call.reject(msg);
                return;
            }

            isListening = true;
            resumeListeningOnResume = false;
            consecutiveNoMatchCount = 0;
            mainHandler.removeCallbacks(restartRunnable);
            startRecognizerSession();
            emitStatus("listening", "en-IN");
            call.resolve();
        });
    }

    private void startRecognizerSession() {
        if (!isListening || isTtsSpeaking) return;

        destroyRecognizer();

        speechRecognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
        speechRecognizer.setRecognitionListener(new RecognitionListener() {
            @Override
            public void onReadyForSpeech(Bundle params) {
                // Ready
            }

            @Override
            public void onBeginningOfSpeech() {}

            @Override
            public void onRmsChanged(float rmsdB) {}

            @Override
            public void onBufferReceived(byte[] buffer) {}

            @Override
            public void onEndOfSpeech() {}

            @Override
            public void onError(int error) {
                if (!isListening) return;

                if (
                    error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ||
                    error == SpeechRecognizer.ERROR_AUDIO
                ) {
                    isListening = false;
                    emitError("RECOGNIZER_FATAL", mapSpeechError(error));
                    emitStatus("error", null);
                    return;
                }

                // Transient error (no match, speech timeout, busy, client) -> progressive backoff
                if (
                    error == SpeechRecognizer.ERROR_NO_MATCH ||
                    error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                ) {
                    consecutiveNoMatchCount = Math.min(consecutiveNoMatchCount + 1, 3);
                } else {
                    consecutiveNoMatchCount = 1;
                }
                long delayMs;
                if (consecutiveNoMatchCount >= 3) {
                    delayMs = 3000L;
                } else if (consecutiveNoMatchCount == 2) {
                    delayMs = 1800L;
                } else {
                    delayMs = 900L;
                }
                mainHandler.removeCallbacks(restartRunnable);
                if (!isTtsSpeaking) {
                    mainHandler.postDelayed(restartRunnable, delayMs);
                }
            }

            @Override
            public void onResults(Bundle results) {
                consecutiveNoMatchCount = 0;
                if (results != null && !isTtsSpeaking) {
                    ArrayList<String> matches = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    float[] scores = results.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES);
                    if (matches != null && !matches.isEmpty()) {
                        String best = matches.get(0);
                        double confidence = (scores != null && scores.length > 0 && scores[0] >= 0f)
                            ? (double) scores[0]
                            : 0.9;
                        emitTranscript(best, confidence);
                    }
                }

                if (isListening && !isTtsSpeaking) {
                    mainHandler.removeCallbacks(restartRunnable);
                    mainHandler.postDelayed(restartRunnable, 350);
                }
            }

            @Override
            public void onPartialResults(Bundle partialResults) {}

            @Override
            public void onEvent(int eventType, Bundle params) {}
        });

        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN");
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L);
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2000L);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());

        try {
            speechRecognizer.startListening(intent);
        } catch (Exception ex) {
            emitError("START_FAILED", ex.getMessage() != null ? ex.getMessage() : "Failed to start recognizer");
            emitStatus("error", null);
            isListening = false;
        }
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        mainHandler.post(() -> {
            isListening = false;
            resumeListeningOnResume = false;
            consecutiveNoMatchCount = 0;
            mainHandler.removeCallbacks(restartRunnable);
            mainHandler.removeCallbacks(ttsWatchdogRunnable);
            destroyRecognizer();
            emitStatus("off", null);
            call.resolve();
        });
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.trim().isEmpty()) {
            call.resolve();
            return;
        }

        final String cleanText = text.trim();
        mainHandler.post(() -> {
            if (tts != null && ttsReady) {
                performSpeak(cleanText);
            } else {
                pendingTtsText = cleanText;
                ensureTtsInitialized();
            }
            call.resolve();
        });
    }

    private void ensureTtsInitialized() {
        if (tts != null) {
            return;
        }

        tts = new TextToSpeech(getContext().getApplicationContext(), status -> {
            mainHandler.post(() -> {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    int langRes = tts.setLanguage(new Locale("en", "IN"));
                    if (langRes == TextToSpeech.LANG_MISSING_DATA || langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
                        tts.setLanguage(Locale.US);
                    }
                    tts.setSpeechRate(1.04f);
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override
                        public void onStart(String utteranceId) {
                            mainHandler.post(() -> {
                                isTtsSpeaking = true;
                                mainHandler.removeCallbacks(restartRunnable);
                                destroyRecognizer();
                            });
                        }

                        @Override
                        public void onDone(String utteranceId) {
                            mainHandler.post(() -> onTtsFinished());
                        }

                        @Override
                        public void onError(String utteranceId) {
                            mainHandler.post(() -> onTtsFinished());
                        }

                        @Override
                        public void onStop(String utteranceId, boolean interrupted) {
                            mainHandler.post(() -> onTtsFinished());
                        }
                    });
                    ttsReady = true;
                    if (pendingTtsText != null) {
                        String queued = pendingTtsText;
                        pendingTtsText = null;
                        performSpeak(queued);
                    }
                } else {
                    ttsReady = false;
                    pendingTtsText = null;
                    try {
                        if (tts != null) {
                            tts.shutdown();
                        }
                    } catch (Exception ignored) {}
                    tts = null;
                    onTtsFinished();
                }
            });
        });
    }

    private void performSpeak(String text) {
        if (tts == null || !ttsReady) {
            pendingTtsText = text;
            return;
        }
        isTtsSpeaking = true;
        mainHandler.removeCallbacks(restartRunnable);
        mainHandler.removeCallbacks(ttsWatchdogRunnable);
        mainHandler.postDelayed(ttsWatchdogRunnable, TTS_SAFETY_TIMEOUT_MS);
        destroyRecognizer();
        Bundle params = new Bundle();
        int res = TextToSpeech.ERROR;
        try {
            res = tts.speak(text, TextToSpeech.QUEUE_FLUSH, params, "lapwork_tts_" + System.currentTimeMillis());
        } catch (Exception ignored) {
            res = TextToSpeech.ERROR;
        }
        if (res == TextToSpeech.ERROR) {
            onTtsFinished();
        }
    }

    private void onTtsFinished() {
        mainHandler.removeCallbacks(ttsWatchdogRunnable);
        isTtsSpeaking = false;
        if (isListening) {
            mainHandler.removeCallbacks(restartRunnable);
            mainHandler.postDelayed(restartRunnable, 500);
        }
    }

    @PluginMethod
    public void updateTimerNotification(PluginCall call) {
        String status = call.getString("status", "idle");
        String lectureName = call.getString("lectureName", "");
        String subject = call.getString("subject", "General");
        long startedAtEpochMs = call.getLong("startedAtEpochMs", 0L);
        long accumulatedMs = call.getLong("accumulatedMs", 0L);

        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !"idle".equals(status) &&
            !askedNotificationPerm &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            askedNotificationPerm = true;
            requestPermissionForAlias("notifications", call, "notificationPermsCallback");
            return;
        }

        dispatchTimerService(status, lectureName, subject, startedAtEpochMs, accumulatedMs);
        call.resolve();
    }

    @PermissionCallback
    private void notificationPermsCallback(PluginCall call) {
        String status = call.getString("status", "idle");
        String lectureName = call.getString("lectureName", "");
        String subject = call.getString("subject", "General");
        long startedAtEpochMs = call.getLong("startedAtEpochMs", 0L);
        long accumulatedMs = call.getLong("accumulatedMs", 0L);

        dispatchTimerService(status, lectureName, subject, startedAtEpochMs, accumulatedMs);
        call.resolve();
    }

    private void dispatchTimerService(
        String status,
        String lectureName,
        String subject,
        long startedAtEpochMs,
        long accumulatedMs
    ) {
        Intent serviceIntent = new Intent(getContext(), LapworkTimerService.class);
        if ("idle".equals(status)) {
            getContext().stopService(serviceIntent);
            return;
        }

        serviceIntent.setAction(LapworkTimerService.ACTION_UPDATE);
        serviceIntent.putExtra(LapworkTimerService.EXTRA_STATUS, status);
        serviceIntent.putExtra(LapworkTimerService.EXTRA_LECTURE_NAME, lectureName);
        serviceIntent.putExtra(LapworkTimerService.EXTRA_SUBJECT, subject);
        serviceIntent.putExtra(LapworkTimerService.EXTRA_STARTED_AT_EPOCH_MS, startedAtEpochMs);
        serviceIntent.putExtra(LapworkTimerService.EXTRA_ACCUMULATED_MS, accumulatedMs);

        ContextCompat.startForegroundService(getContext(), serviceIntent);
    }

    private void destroyRecognizer() {
        if (speechRecognizer != null) {
            try {
                speechRecognizer.cancel();
            } catch (Exception ignored) {}
            try {
                speechRecognizer.destroy();
            } catch (Exception ignored) {}
            speechRecognizer = null;
        }
    }

    private void emitStatus(String status, String locale) {
        JSObject data = new JSObject();
        data.put("type", "status");
        data.put("status", status);
        if (locale != null) {
            data.put("locale", locale);
        }
        notifyListeners(VOICE_EVENT, data);
    }

    private void emitTranscript(String text, double confidence) {
        JSObject data = new JSObject();
        data.put("type", "transcript");
        data.put("text", text);
        data.put("confidence", confidence);
        notifyListeners(VOICE_EVENT, data);
    }

    private void emitError(String code, String message) {
        JSObject data = new JSObject();
        data.put("type", "error");
        data.put("code", code);
        data.put("message", message);
        notifyListeners(VOICE_EVENT, data);
    }

    private String mapSpeechError(int code) {
        switch (code) {
            case SpeechRecognizer.ERROR_AUDIO:
                return "Audio recording error on microphone.";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "Microphone permission denied.";
            case SpeechRecognizer.ERROR_NO_MATCH:
                return "No speech matched.";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "No speech input.";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "Speech recognizer busy.";
            default:
                return "Speech recognition error (" + code + ")";
        }
    }

    @Override
    protected void handleOnPause() {
        mainHandler.post(() -> {
            if (isListening) {
                resumeListeningOnResume = true;
                isListening = false;
                mainHandler.removeCallbacks(restartRunnable);
                destroyRecognizer();
                emitStatus("off", null);
            }
        });
        super.handleOnPause();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        mainHandler.post(() -> {
            if (
                resumeListeningOnResume &&
                !isListening &&
                getPermissionState("microphone") == PermissionState.GRANTED &&
                SpeechRecognizer.isRecognitionAvailable(getContext())
            ) {
                resumeListeningOnResume = false;
                consecutiveNoMatchCount = 0;
                isListening = true;
                mainHandler.removeCallbacks(restartRunnable);
                startRecognizerSession();
                emitStatus("listening", "en-IN");
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        isListening = false;
        resumeListeningOnResume = false;
        isTtsSpeaking = false;
        mainHandler.removeCallbacks(restartRunnable);
        mainHandler.removeCallbacks(ttsWatchdogRunnable);
        destroyRecognizer();
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Exception ignored) {}
            tts = null;
        }
        super.handleOnDestroy();
    }
}
