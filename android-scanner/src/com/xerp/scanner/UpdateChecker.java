package com.xerp.scanner;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.ProgressDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * Fork: 盘点助手的客户端更新，做法与主程序 (android/MainActivity) 相同：
 * 开启约 5 秒后自动检查，一天最多一次；有新版本跳出对话框，下载并核对 SHA-256 后交给系统安装程序，
 * 用户还要在系统画面再确认一次，不会静默更新。清单只读本 fork 的 updates.json，安装包必须是本 fork 的 Release 附件。
 */
public final class UpdateChecker {
    static final String UPDATE_REPO = "wartw/x.erp";
    static final String UPDATE_MANIFEST = "https://raw.githubusercontent.com/" + UPDATE_REPO + "/main/updates.json";
    static final String UPDATE_PKG_PREFIX = "https://github.com/" + UPDATE_REPO + "/releases/download/";
    static final String PACKAGE_KEY = "scanner";
    private static final long DAY = 24 * 3600 * 1000L;
    private static final Handler UI = new Handler(Looper.getMainLooper());

    private UpdateChecker() { }

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("xerp_update", Context.MODE_PRIVATE); }

    static File dir(Context c) {
        File base = c.getExternalFilesDir(null);
        if (base == null) base = c.getFilesDir();
        return new File(base, "updates");
    }

    static String versionName(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
    }

    private static long versionCode(Context c) {
        try {
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) { return 0; }
    }

    /** 开启后自动检查：一天最多一次。 */
    public static void autoCheck(Activity act) {
        UI.postDelayed(() -> {
            if (act.isFinishing() || act.isDestroyed()) return;
            long last = prefs(act).getLong("lastUpdateCheck", 0);
            if (System.currentTimeMillis() - last < DAY) return;
            prefs(act).edit().putLong("lastUpdateCheck", System.currentTimeMillis()).apply();
            check(act, false);
        }, 5000);
    }

    /** 设置页的「检查更新」按钮。 */
    public static void check(Activity act, boolean manual) {
        if (manual) Ui.toast(act, "正在检查更新…");
        final String cur = versionName(act);
        final long curCode = versionCode(act);
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(UPDATE_MANIFEST).openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                c.setRequestProperty("User-Agent", "x.erp-scanner/" + cur);
                int code = c.getResponseCode();
                if (code != 200) throw new Exception("HTTP " + code);
                JSONObject j = new JSONObject(readText(c.getInputStream()));
                JSONObject pkgs = j.optJSONObject("packages");
                JSONObject p = pkgs == null ? null : pkgs.optJSONObject(PACKAGE_KEY);
                if (p == null) throw new Exception("更新清单里没有盘点助手");
                String latest = p.optString("version", "");
                long latestCode = p.optLong("versionCode", 0);
                boolean newer = latestCode > 0 ? latestCode > curCode : compareVersion(latest, cur) > 0;
                if (!newer) {
                    if (manual) UI.post(() -> Ui.toast(act, "已是最新版本 v" + cur));
                    return;
                }
                String url = p.optString("url", ""), sha = p.optString("sha256", "");
                if (url.isEmpty() || sha.isEmpty()) throw new Exception("更新清单缺少安装包地址");
                if (!url.startsWith(UPDATE_PKG_PREFIX)) throw new Exception("安装包地址不在允许的范围内");
                long size = p.optLong("size", 0);
                String notes = notesText(j.optJSONArray("notes"));
                UI.post(() -> showDialog(act, cur, latest, url, sha, size, notes));
            } catch (Exception e) {
                if (manual) UI.post(() -> Ui.toast(act, "检查更新失败：" + e.getMessage()));
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }

    private static void showDialog(Activity act, String cur, String latest, String url, String sha, long size, String notes) {
        if (act.isFinishing() || act.isDestroyed()) return;
        String msg = "当前版本 v" + cur + "，最新版本 v" + latest + (size > 0 ? " · " + formatSize(size) : "") + "\n\n"
            + notes + "\n下载后系统会再次确认安装，不会静默更新。";
        new AlertDialog.Builder(act)
            .setTitle("发现新版本 v" + latest)
            .setMessage(msg)
            .setPositiveButton("下载并安装", (d, w) -> download(act, latest, url, sha, size))
            .setNegativeButton("稍后", null)
            .show();
    }

    private static void download(Activity act, String version, String url, String sha, long size) {
        File d = dir(act);
        if (!d.exists() && !d.mkdirs()) { Ui.toast(act, "无法创建下载目录"); return; }
        File file = new File(d, "xerp-scanner-" + version.replaceAll("[^0-9.]", "_") + ".apk");
        ProgressDialog pd = new ProgressDialog(act);
        pd.setTitle("下载盘点助手 " + version);
        pd.setMessage("准备下载…");
        pd.setProgressStyle(ProgressDialog.STYLE_HORIZONTAL);
        pd.setMax(100);
        pd.setCancelable(false);
        pd.show();
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(10000);
                c.setReadTimeout(30000);
                c.setRequestProperty("User-Agent", "x.erp-scanner/" + versionName(act));
                int code = c.getResponseCode();
                if (code != 200) throw new Exception("HTTP " + code);
                long total = c.getContentLengthLong();
                if (total <= 0) total = size;
                long got = 0;
                int lastPct = -1;
                try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(file)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        got += n;
                        if (total > 0) {
                            int pct = (int) (got * 100 / total);
                            if (pct != lastPct) {
                                lastPct = pct;
                                final int show = pct;
                                UI.post(() -> { if (pd.isShowing()) pd.setProgress(show); });
                            }
                        }
                    }
                }
                if (!sha256(file).equalsIgnoreCase(sha)) throw new Exception("安装包 SHA-256 校验失败");
                if (size > 0 && file.length() != size) throw new Exception("安装包大小与更新清单不一致");
                UI.post(() -> { dismiss(pd); install(act, file); });
            } catch (Exception e) {
                try { file.delete(); } catch (Exception ignored) { }
                UI.post(() -> { dismiss(pd); Ui.toast(act, "下载失败：" + e.getMessage()); });
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }

    private static void dismiss(ProgressDialog pd) { try { if (pd.isShowing()) pd.dismiss(); } catch (Exception ignored) { } }

    private static void install(Activity act, File file) {
        if (act.isFinishing() || act.isDestroyed()) return;
        if (Build.VERSION.SDK_INT >= 26 && !act.getPackageManager().canRequestPackageInstalls()) {
            prefs(act).edit().putString("pendingApk", file.getAbsolutePath()).apply();
            Ui.toast(act, "请允许盘点助手安装未知应用，返回后会继续安装");
            try { act.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + act.getPackageName()))); }
            catch (Exception e) { Ui.toast(act, "请在系统设置里允许安装未知应用"); }
            return;
        }
        prefs(act).edit().remove("pendingApk").apply();
        Uri uri = Uri.parse("content://" + act.getPackageName() + ".updates/" + Uri.encode(file.getName()));
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try { act.startActivity(i); }
        catch (ActivityNotFoundException e) { Ui.toast(act, "没有找到系统安装程序"); }
    }

    /** 从「允许安装未知应用」设置返回后继续安装（安装前仍由系统画面确认）。 */
    public static void resumePendingInstall(Activity act) {
        String path = prefs(act).getString("pendingApk", "");
        if (path.isEmpty()) return;
        File f = new File(path);
        if (!f.isFile() || !dir(act).equals(f.getParentFile())) { prefs(act).edit().remove("pendingApk").apply(); return; }
        if (Build.VERSION.SDK_INT >= 26 && !act.getPackageManager().canRequestPackageInstalls()) return;
        install(act, f);
    }

    private static String readText(InputStream in) throws Exception {
        try (InputStream input = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = input.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        }
    }

    private static String notesText(JSONArray arr) {
        if (arr == null) return "";
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < arr.length(); i++) b.append("• ").append(arr.optString(i)).append('\n');
        return b.toString();
    }

    private static String sha256(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        StringBuilder s = new StringBuilder();
        for (byte b : md.digest()) s.append(String.format("%02x", b));
        return s.toString();
    }

    private static String formatSize(long n) {
        if (n >= 1024 * 1024) return String.format("%.1f MB", n / 1024.0 / 1024.0);
        return Math.max(1, Math.round(n / 1024.0)) + " KB";
    }

    static int compareVersion(String a, String b) {
        String[] x = String.valueOf(a).split("\\."), y = String.valueOf(b).split("\\.");
        for (int i = 0; i < Math.max(Math.max(x.length, y.length), 4); i++) {
            int n = i < x.length ? parseInt(x[i]) : 0, m = i < y.length ? parseInt(y[i]) : 0;
            if (n != m) return n - m;
        }
        return 0;
    }

    private static int parseInt(String s) {
        try { return Integer.parseInt(s); } catch (Exception e) { return 0; }
    }
}
