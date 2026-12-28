package com.xerp.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * 打卡验证（fork）：读取手机定位、目前连接的 Wi-Fi 和 NFC 标签 ID，交给页面送到服务端核对。
 * 页面调用 XerpApp.punchContext(reqId, {"gps":true,"wifi":true,"nfc":false})，
 * 结果以 window.__xerpPunchContext(reqId, json) 回传；只在用户按下打卡时读取，不在背景追踪。
 */
final class PunchSensors {
    static final int REQ_PERMISSION = 731;
    private static final long GPS_WAIT_MS = 12000, NFC_WAIT_MS = 30000;
    private static final float GOOD_ACCURACY_M = 30f;

    private final Activity act;
    private final WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());

    private String reqId;
    private boolean wantGps, wantWifi, wantNfc, gpsDone, nfcDone;
    private JSONObject result;
    private LocationManager lm;
    private LocationListener listener;
    private Location best;
    private boolean nfcOn;
    private final Runnable gpsTimeout = () -> finishGps(true);
    private final Runnable nfcTimeout = () -> finishNfc(null, "没有感应到标签");

    PunchSensors(Activity a, WebView w) { act = a; web = w; }

    /** Called from the JavaScript bridge thread. */
    void start(String id, String json) {
        ui.post(() -> {
            stopAll();
            reqId = id == null ? "" : id;
            result = new JSONObject();
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                wantGps = o.optBoolean("gps"); wantWifi = o.optBoolean("wifi"); wantNfc = o.optBoolean("nfc");
            } catch (Exception e) { wantGps = wantWifi = wantNfc = false; }
            if ((wantGps || wantWifi) && !hasFine() && Build.VERSION.SDK_INT >= 23) {
                act.requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_PERMISSION);
                return;
            }
            gather();
        });
    }

    void cancel(String id) {
        ui.post(() -> { if (reqId != null && reqId.equals(id)) { stopAll(); reqId = null; } });
    }

    void onPermissionResult() {
        ui.post(() -> { if (reqId != null) gather(); });
    }

    /** NFC reader mode only works while the screen is in front; report what we have when leaving. */
    void onPause() {
        if (reqId == null) return;
        if (wantNfc && !nfcDone) finishNfc(null, "已离开画面，NFC 感应已取消");
        if (wantGps && !gpsDone) finishGps(true);
    }

    void destroy() { stopAll(); reqId = null; }

    private void gather() {
        gpsDone = !wantGps; nfcDone = !wantNfc;
        if (wantWifi) put("wifi", readWifi());
        if (wantGps) startGps();
        if (wantNfc) startNfc();
        maybeDeliver();
    }

    private boolean hasFine() {
        return Build.VERSION.SDK_INT < 23 || act.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasCoarse() {
        return Build.VERSION.SDK_INT < 23 || act.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private JSONObject readWifi() {
        JSONObject w = new JSONObject();
        try {
            if (!hasFine()) return w.put("error", "未授权精确定位，手机不提供 Wi-Fi 名称");
            WifiManager wm = (WifiManager) act.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm == null || !wm.isWifiEnabled()) return w.put("error", "Wi-Fi 没有开启");
            WifiInfo info = wm.getConnectionInfo();
            String ssid = info == null ? null : info.getSSID();
            String bssid = info == null ? null : info.getBSSID();
            if (ssid == null || "<unknown ssid>".equals(ssid)) ssid = "";
            if (ssid.length() > 1 && ssid.startsWith("\"") && ssid.endsWith("\"")) ssid = ssid.substring(1, ssid.length() - 1);
            if (bssid == null || "02:00:00:00:00:00".equals(bssid)) bssid = "";
            if (ssid.isEmpty() && bssid.isEmpty()) return w.put("error", "没有连上 Wi-Fi，或手机的定位服务没有开启");
            w.put("ssid", ssid); w.put("bssid", bssid);
        } catch (Exception e) {
            try { w.put("error", "读不到 Wi-Fi"); } catch (Exception ignored) {}
        }
        return w;
    }

    private void startGps() {
        if (!hasFine() && !hasCoarse()) { putError("gps", "未授权定位"); gpsDone = true; return; }
        lm = (LocationManager) act.getSystemService(Context.LOCATION_SERVICE);
        boolean gpsOn = false, netOn = false;
        try { gpsOn = lm != null && lm.isProviderEnabled(LocationManager.GPS_PROVIDER); netOn = lm != null && lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER); } catch (Exception ignored) {}
        if (!gpsOn && !netOn) { putError("gps", "手机的定位服务没有开启"); gpsDone = true; return; }
        best = null;
        listener = new LocationListener() {
            @Override public void onLocationChanged(Location l) { consider(l); }
            @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
            @Override public void onProviderEnabled(String provider) {}
            @Override public void onProviderDisabled(String provider) {}
        };
        try {
            if (gpsOn) lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0L, 0f, listener, Looper.getMainLooper());
            if (netOn) lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 0L, 0f, listener, Looper.getMainLooper());
        } catch (SecurityException e) { putError("gps", "未授权定位"); stopGps(); gpsDone = true; return; }
        ui.postDelayed(gpsTimeout, GPS_WAIT_MS);
    }

    private void consider(Location l) {
        if (l == null || gpsDone) return;
        if (best == null || (l.hasAccuracy() && (!best.hasAccuracy() || l.getAccuracy() < best.getAccuracy()))) best = l;
        if (best.hasAccuracy() && best.getAccuracy() <= GOOD_ACCURACY_M) finishGps(false);
    }

    private void finishGps(boolean timedOut) {
        if (gpsDone) return;
        gpsDone = true;
        ui.removeCallbacks(gpsTimeout);
        stopGps();
        if (best == null) putError("gps", timedOut ? "定位超时，请到户外或靠窗再试" : "定位失败");
        else {
            try {
                JSONObject g = new JSONObject();
                g.put("lat", best.getLatitude()); g.put("lng", best.getLongitude());
                g.put("accuracy", best.hasAccuracy() ? best.getAccuracy() : 9999);
                boolean mock = Build.VERSION.SDK_INT >= 31 ? best.isMock() : (Build.VERSION.SDK_INT >= 18 && best.isFromMockProvider());
                g.put("mock", mock);
                g.put("provider", String.valueOf(best.getProvider()));
                put("gps", g);
            } catch (Exception e) { putError("gps", "定位失败"); }
        }
        maybeDeliver();
    }

    private void stopGps() {
        if (lm != null && listener != null) { try { lm.removeUpdates(listener); } catch (Exception ignored) {} }
        listener = null;
    }

    private void startNfc() {
        NfcAdapter nfc = NfcAdapter.getDefaultAdapter(act);
        if (nfc == null) { putError("nfc", "这台手机没有 NFC"); nfcDone = true; return; }
        if (!nfc.isEnabled()) { putError("nfc", "NFC 没有开启，请到手机设置打开"); nfcDone = true; return; }
        int flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_NFC_F
                | NfcAdapter.FLAG_READER_NFC_V | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK;
        try {
            nfc.enableReaderMode(act, tag -> ui.post(() -> finishNfc(tag, null)), flags, null);
            nfcOn = true;
            Toast.makeText(act, "请把手机靠近打卡 NFC 标签", Toast.LENGTH_LONG).show();
            ui.postDelayed(nfcTimeout, NFC_WAIT_MS);
        } catch (Exception e) { putError("nfc", "无法启动 NFC 感应"); nfcDone = true; }
    }

    private void finishNfc(Tag tag, String error) {
        if (nfcDone) return;
        nfcDone = true;
        ui.removeCallbacks(nfcTimeout);
        stopNfc();
        byte[] id = tag == null ? null : tag.getId();
        if (id == null || id.length == 0) putError("nfc", error == null ? "读不到标签 ID" : error);
        else {
            StringBuilder sb = new StringBuilder();
            for (byte b : id) sb.append(String.format("%02X", b & 0xff));
            try { put("nfc", new JSONObject().put("id", sb.toString())); } catch (Exception ignored) {}
        }
        maybeDeliver();
    }

    private void stopNfc() {
        if (!nfcOn) return;
        nfcOn = false;
        try { NfcAdapter nfc = NfcAdapter.getDefaultAdapter(act); if (nfc != null) nfc.disableReaderMode(act); } catch (Exception ignored) {}
    }

    private void stopAll() {
        ui.removeCallbacks(gpsTimeout); ui.removeCallbacks(nfcTimeout);
        stopGps(); stopNfc();
        gpsDone = nfcDone = true;
    }

    private void put(String k, JSONObject v) { try { result.put(k, v); } catch (Exception ignored) {} }

    private void putError(String k, String msg) { try { result.put(k, new JSONObject().put("error", msg)); } catch (Exception ignored) {} }

    private void maybeDeliver() {
        if (reqId == null || !gpsDone || !nfcDone) return;
        String id = reqId, json = result.toString();
        reqId = null;
        web.evaluateJavascript("window.__xerpPunchContext&&window.__xerpPunchContext("
                + JSONObject.quote(id) + "," + JSONObject.quote(json) + ")", null);
    }
}
