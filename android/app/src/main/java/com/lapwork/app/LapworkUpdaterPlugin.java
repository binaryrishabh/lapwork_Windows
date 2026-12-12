package com.lapwork.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

@CapacitorPlugin(name = "LapworkUpdater")
public class LapworkUpdaterPlugin extends Plugin {
    private static final String UPDATE_EVENT = "updateEvent";
    public static final String DEFAULT_FEED_URL =
        "https://github.com/binaryrishabh/lapwork_Windows/releases/latest/download/android-latest.json";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean checkInFlight = new AtomicBoolean(false);

    private volatile String readyApkPath = null;
    private volatile String readyVersion = null;
    private volatile String readyReleaseNotes = null;
    private volatile String downloadingVersion = null;
    private volatile int downloadingPercent = 0;

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            PackageInfo info = getInstalledPackageInfo(getContext());
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : info.versionCode;
            String versionName = info.versionName != null ? info.versionName : "0.0.0";

            JSObject res = new JSObject();
            res.put("versionName", versionName);
            res.put("versionCode", versionCode);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Failed to read installed version: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void checkAndDownloadUpdate(PluginCall call) {
        final boolean manual = Boolean.TRUE.equals(call.getBoolean("manual", false));
        final String requestedUrl = call.getString("feedUrl");
        final String feedUrl =
            (requestedUrl != null && !requestedUrl.trim().isEmpty())
                ? requestedUrl.trim()
                : DEFAULT_FEED_URL;

        if (!checkInFlight.compareAndSet(false, true)) {
            JSObject res = new JSObject();
            if (downloadingVersion != null) {
                res.put("status", "downloading");
                res.put("version", downloadingVersion);
                res.put("percent", downloadingPercent);
            } else {
                res.put("status", "checking");
            }
            call.resolve(res);
            return;
        }

        executor.execute(() -> {
            try {
                emitChecking(manual);

                PackageInfo pInfo = getInstalledPackageInfo(getContext());
                long installedCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? pInfo.getLongVersionCode()
                    : pInfo.versionCode;
                String installedName = pInfo.versionName != null ? pInfo.versionName : "0.0.0";

                String rawJson = fetchText(feedUrl);
                JSONObject manifest = new JSONObject(rawJson);

                String remoteVersionRaw = manifest.optString("version", "").trim();
                String remoteVersion = remoteVersionRaw.startsWith("v") || remoteVersionRaw.startsWith("V")
                    ? remoteVersionRaw.substring(1)
                    : remoteVersionRaw;
                long remoteCode = manifest.optLong("versionCode", 0L);
                String apkUrl = manifest.optString("apkUrl", "").trim();
                String releaseNotes = manifest.optString("releaseNotes", "").trim();
                String expectedSha256 = manifest.optString("sha256", "").trim().toLowerCase();

                if (remoteVersion.isEmpty() || apkUrl.isEmpty()) {
                    throw new IOException("Invalid update manifest missing version or apkUrl.");
                }

                boolean newer = remoteCode > installedCode || isNewerSemver(remoteVersion, installedName);
                if (!newer) {
                    readyApkPath = null;
                    readyVersion = null;
                    readyReleaseNotes = null;
                    emitUpToDate(installedName, manual);
                    JSObject res = new JSObject();
                    res.put("status", "up-to-date");
                    res.put("currentVersion", installedName);
                    call.resolve(res);
                    return;
                }

                // If same version is already verified and cached locally, reuse it;
                // if a strictly newer remote version exists, download the newer APK instead.
                if (readyApkPath != null && readyVersion != null && !isNewerSemver(remoteVersion, readyVersion)) {
                    File cached = new File(readyApkPath);
                    if (
                        cached.exists() &&
                        cached.isFile() &&
                        cached.length() > 0 &&
                        (expectedSha256.isEmpty() || expectedSha256.equalsIgnoreCase(computeSha256(cached)))
                    ) {
                        emitReady(readyVersion, readyReleaseNotes, readyApkPath, manual);
                        JSObject res = new JSObject();
                        res.put("status", "ready");
                        res.put("version", readyVersion);
                        res.put("apkPath", readyApkPath);
                        call.resolve(res);
                        return;
                    }
                    readyApkPath = null;
                    readyVersion = null;
                    readyReleaseNotes = null;
                }

                File apkFile = downloadApk(apkUrl, remoteVersion, expectedSha256, releaseNotes, manual);
                readyApkPath = apkFile.getAbsolutePath();
                readyVersion = remoteVersion;
                readyReleaseNotes = releaseNotes.isEmpty() ? null : releaseNotes;

                emitReady(remoteVersion, readyReleaseNotes, readyApkPath, manual);
                JSObject res = new JSObject();
                res.put("status", "ready");
                res.put("version", remoteVersion);
                res.put("apkPath", readyApkPath);
                call.resolve(res);
            } catch (Exception ex) {
                String msg = ex.getMessage() != null && !ex.getMessage().isEmpty()
                    ? ex.getMessage()
                    : "Update check failed";
                emitError(msg, manual);
                JSObject res = new JSObject();
                res.put("status", "error");
                res.put("message", msg);
                call.resolve(res);
            } finally {
                downloadingVersion = null;
                downloadingPercent = 0;
                checkInFlight.set(false);
            }
        });
    }

    @PluginMethod
    public void installDownloadedUpdate(PluginCall call) {
        String path = call.getString("apkPath");
        if (path == null || path.trim().isEmpty()) {
            path = readyApkPath;
        }

        if (path == null || path.trim().isEmpty()) {
            call.reject("No downloaded update APK is available.");
            return;
        }

        File apkFile = new File(path);
        if (!apkFile.exists() || !apkFile.isFile() || apkFile.length() <= 0) {
            readyApkPath = null;
            call.reject("Downloaded update APK file is missing.");
            return;
        }

        Context context = getContext();
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.getPackageManager().canRequestPackageInstalls()
        ) {
            Intent permIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName())
            );
            permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(permIntent);

            JSObject res = new JSObject();
            res.put("status", "permission-required");
            call.resolve(res);
            return;
        }

        try {
            Uri apkUri = FileProvider.getUriForFile(
                context,
                context.getPackageName() + ".fileprovider",
                apkFile
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(installIntent);

            JSObject res = new JSObject();
            res.put("status", "launching");
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Failed to launch Android installer: " + ex.getMessage(), ex);
        }
    }

    private PackageInfo getInstalledPackageInfo(Context context) throws PackageManager.NameNotFoundException {
        PackageManager pm = context.getPackageManager();
        String pkgName = context.getPackageName();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(0));
        }
        return pm.getPackageInfo(pkgName, 0);
    }

    private HttpURLConnection openWithRedirects(String urlStr, String acceptHeader) throws IOException {
        String currentUrl = urlStr;
        for (int hops = 0; hops < 6; hops++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(currentUrl).openConnection();
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("User-Agent", "Lapwork-Android-Updater");
            if (acceptHeader != null) {
                conn.setRequestProperty("Accept", acceptHeader);
            }

            int code = conn.getResponseCode();
            if (
                code == HttpURLConnection.HTTP_MOVED_PERM ||
                code == HttpURLConnection.HTTP_MOVED_TEMP ||
                code == HttpURLConnection.HTTP_SEE_OTHER ||
                code == 307 ||
                code == 308
            ) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IOException("Redirect without Location header from " + currentUrl);
                }
                currentUrl = new URL(new URL(currentUrl), location).toString();
                continue;
            }

            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new IOException("HTTP " + code + " while fetching " + currentUrl);
            }
            return conn;
        }
        throw new IOException("Too many redirects while fetching " + urlStr);
    }

    private String fetchText(String urlStr) throws IOException {
        HttpURLConnection conn = openWithRedirects(urlStr, "application/json");
        try (
            InputStream is = conn.getInputStream();
            BufferedReader reader = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))
        ) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line).append('\n');
            }
            return sb.toString();
        } finally {
            conn.disconnect();
        }
    }

    private File downloadApk(
        String apkUrl,
        String version,
        String expectedSha256,
        String releaseNotes,
        boolean manual
    )
        throws IOException {
        File updatesDir = new File(getContext().getCacheDir(), "updates");
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            throw new IOException("Could not create updates cache directory.");
        }

        String safeVersion = version.replaceAll("[^0-9A-Za-z._-]", "_");
        File targetApk = new File(updatesDir, "lapwork-update-" + safeVersion + ".apk");
        File partFile = new File(updatesDir, "lapwork-update-" + safeVersion + ".apk.part");

        cleanupOldUpdateFiles(updatesDir, targetApk.getName());

        if (targetApk.exists() && targetApk.isFile() && targetApk.length() > 0) {
            if (!expectedSha256.isEmpty()) {
                if (expectedSha256.equalsIgnoreCase(computeSha256(targetApk))) {
                    return targetApk;
                }
                targetApk.delete();
            }
        }

        HttpURLConnection conn = openWithRedirects(apkUrl, "application/vnd.android.package-archive");
        long totalBytes = conn.getContentLengthLong();

        if (
            expectedSha256.isEmpty() &&
            targetApk.exists() &&
            targetApk.isFile() &&
            totalBytes > 0 &&
            targetApk.length() == totalBytes
        ) {
            conn.disconnect();
            return targetApk;
        }

        downloadingVersion = version;
        downloadingPercent = 0;
        emitDownloading(version, 0, releaseNotes, manual);

        long downloaded = 0L;
        int lastPercent = 0;
        long lastEmitMs = System.currentTimeMillis();

        try (
            InputStream in = new BufferedInputStream(conn.getInputStream());
            FileOutputStream out = new FileOutputStream(partFile)
        ) {
            byte[] buffer = new byte[16 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
                downloaded += read;

                if (totalBytes > 0) {
                    int percent = (int) Math.min(99L, (downloaded * 100L) / totalBytes);
                    long now = System.currentTimeMillis();
                    if (percent >= lastPercent + 2 || now - lastEmitMs >= 300L) {
                        lastPercent = percent;
                        downloadingPercent = percent;
                        lastEmitMs = now;
                        emitDownloading(version, percent, releaseNotes, manual);
                    }
                }
            }
            out.flush();
        } finally {
            conn.disconnect();
        }

        if (downloaded <= 0L || (totalBytes > 0L && downloaded != totalBytes)) {
            if (partFile.exists()) partFile.delete();
            throw new IOException("Incomplete APK download (" + downloaded + "/" + totalBytes + " bytes).");
        }

        if (!expectedSha256.isEmpty()) {
            String actualSha = computeSha256(partFile);
            if (!expectedSha256.equalsIgnoreCase(actualSha)) {
                if (partFile.exists()) partFile.delete();
                if (targetApk.exists()) targetApk.delete();
                throw new IOException("Downloaded APK failed SHA-256 integrity verification.");
            }
        }

        if (targetApk.exists()) {
            targetApk.delete();
        }
        if (!partFile.renameTo(targetApk)) {
            throw new IOException("Failed to finalize downloaded APK.");
        }

        downloadingPercent = 100;
        emitDownloading(version, 100, releaseNotes, manual);
        return targetApk;
    }

    private static String computeSha256(File file) throws IOException {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[16 * 1024];
            try (InputStream fis = new FileInputStream(file)) {
                int read;
                while ((read = fis.read(buffer)) != -1) {
                    digest.update(buffer, 0, read);
                }
            }
            byte[] hash = digest.digest();
            StringBuilder hex = new StringBuilder(hash.length * 2);
            for (byte b : hash) {
                int v = b & 0xff;
                if (v < 16) hex.append('0');
                hex.append(Integer.toHexString(v));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException ex) {
            throw new IOException("SHA-256 algorithm unavailable.", ex);
        }
    }

    private void cleanupOldUpdateFiles(File updatesDir, String keepName) {
        File[] files = updatesDir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (f.isFile() && !f.getName().equals(keepName)) {
                f.delete();
            }
        }
    }

    private static boolean isNewerSemver(String remote, String current) {
        int[] r = parseSemverParts(remote);
        int[] c = parseSemverParts(current);
        int len = Math.max(r.length, c.length);
        for (int i = 0; i < len; i++) {
            int rv = i < r.length ? r[i] : 0;
            int cv = i < c.length ? c[i] : 0;
            if (rv != cv) {
                return rv > cv;
            }
        }
        return false;
    }

    private static int[] parseSemverParts(String raw) {
        if (raw == null) return new int[] { 0, 0, 0 };
        String cleaned = raw.trim();
        if (cleaned.startsWith("v") || cleaned.startsWith("V")) {
            cleaned = cleaned.substring(1);
        }
        int dashIdx = cleaned.indexOf('-');
        if (dashIdx >= 0) {
            cleaned = cleaned.substring(0, dashIdx);
        }
        String[] tokens = cleaned.split("\\.");
        int[] parts = new int[Math.max(3, tokens.length)];
        for (int i = 0; i < tokens.length; i++) {
            try {
                parts[i] = Integer.parseInt(tokens[i].replaceAll("[^0-9]", ""));
            } catch (NumberFormatException ignored) {
                parts[i] = 0;
            }
        }
        return parts;
    }

    private void emitChecking(boolean manual) {
        JSObject data = new JSObject();
        data.put("status", "checking");
        data.put("manual", manual);
        notifyListeners(UPDATE_EVENT, data);
    }

    private void emitUpToDate(String currentVersion, boolean manual) {
        JSObject data = new JSObject();
        data.put("status", "up-to-date");
        data.put("currentVersion", currentVersion);
        data.put("manual", manual);
        notifyListeners(UPDATE_EVENT, data);
    }

    private void emitDownloading(String version, int percent, String releaseNotes, boolean manual) {
        JSObject data = new JSObject();
        data.put("status", "downloading");
        data.put("version", version);
        data.put("percent", percent);
        if (releaseNotes != null && !releaseNotes.isEmpty()) {
            data.put("releaseNotes", releaseNotes);
        }
        data.put("manual", manual);
        notifyListeners(UPDATE_EVENT, data);
    }

    private void emitReady(String version, String releaseNotes, String apkPath, boolean manual) {
        JSObject data = new JSObject();
        data.put("status", "ready");
        data.put("version", version);
        data.put("apkPath", apkPath);
        if (releaseNotes != null && !releaseNotes.isEmpty()) {
            data.put("releaseNotes", releaseNotes);
        }
        data.put("manual", manual);
        notifyListeners(UPDATE_EVENT, data);
    }

    private void emitError(String message, boolean manual) {
        JSObject data = new JSObject();
        data.put("status", "error");
        data.put("message", message);
        data.put("manual", manual);
        notifyListeners(UPDATE_EVENT, data);
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
