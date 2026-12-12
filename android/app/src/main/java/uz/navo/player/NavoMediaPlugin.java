package uz.navo.player;

import android.Manifest;
import android.content.Context;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Bridge between the web player and PlaybackService. */
@CapacitorPlugin(name = "NavoMedia")
public class NavoMediaPlugin extends Plugin {

    private static NavoMediaPlugin instance;
    private boolean askedNotif = false;

    @Override
    public void load() {
        instance = this;
    }

    static void emit(String action) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("action", action);
        instance.notifyListeners("action", o, true);
    }

    static void emitSeek(double seconds) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("action", "seek");
        o.put("time", seconds);
        instance.notifyListeners("action", o, true);
    }

    @PluginMethod
    public void update(PluginCall call) {
        boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        Intent i = new Intent(getContext(), PlaybackService.class)
            .setAction(PlaybackService.ACTION_UPDATE)
            .putExtra("title", call.getString("title", "Navo"))
            .putExtra("artist", call.getString("artist", ""))
            .putExtra("album", call.getString("album", ""))
            .putExtra("playing", playing)
            .putExtra("fav", Boolean.TRUE.equals(call.getBoolean("fav", false)));
        Double dur = call.getDouble("duration");
        if (dur != null && dur > 0) i.putExtra("duration", (long) (dur * 1000));
        Double pos = call.getDouble("position");
        if (pos != null && pos >= 0) i.putExtra("position", (long) (pos * 1000));
        Double rate = call.getDouble("rate");
        if (rate != null && rate > 0) i.putExtra("rate", rate.floatValue());
        Integer color = call.getInt("color");
        if (color != null) i.putExtra("color", 0xFF000000 | color);
        String art = call.getString("art");
        if (art != null) i.putExtra("art", art);
        if (Boolean.TRUE.equals(call.getBoolean("artReset", false))) i.putExtra("artReset", true);
        try {
            if (playing && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getContext().startForegroundService(i);
            } else {
                getContext().startService(i);
            }
        } catch (Exception ignored) {
            // Background-start restrictions: the notification simply isn't updated.
        }
        if (playing) askNotificationPermission();
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        try {
            getContext().startService(new Intent(getContext(), PlaybackService.class).setAction(PlaybackService.ACTION_STOP));
        } catch (Exception ignored) {}
        call.resolve();
    }

    /** Is Navo exempt from battery optimisation (so the system does not slow it with the screen off)? */
    @PluginMethod
    public void batteryStatus(PluginCall call) {
        boolean exempt = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            exempt = pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
        }
        JSObject o = new JSObject();
        o.put("exempt", exempt);
        o.put("maker", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
        call.resolve(o);
    }

    /** Status and navigation bars follow the app's theme (Oq: light bars with dark icons). */
    @PluginMethod
    public void barTheme(PluginCall call) {
        final boolean light = Boolean.TRUE.equals(call.getBoolean("light", false));
        final String hex = call.getString("color", light ? "#E9EAEF" : "#07070D");
        if (getActivity() == null) { call.resolve(); return; }
        getActivity().runOnUiThread(() -> {
            try {
                android.view.Window w = getActivity().getWindow();
                int c = android.graphics.Color.parseColor(hex);
                w.setStatusBarColor(c);
                w.setNavigationBarColor(c);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    android.view.View d = w.getDecorView();
                    int f = d.getSystemUiVisibility();
                    f = light ? (f | android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR) : (f & ~android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                        f = light ? (f | android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR) : (f & ~android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                    d.setSystemUiVisibility(f);
                }
            } catch (Exception ignored) { }
        });
        call.resolve();
    }

    /** Opens the system dialog that lets the user exempt Navo; falls back to the settings list. */
    @PluginMethod
    public void batteryAsk(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) { call.resolve(); return; }
        Context ctx = getActivity() != null ? getActivity() : getContext();
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
            if (getActivity() == null) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            try {
                Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                if (getActivity() == null) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            } catch (Exception ignored) { }
        }
        call.resolve();
    }

    private void askNotificationPermission() {
        if (askedNotif || Build.VERSION.SDK_INT < 33 || getActivity() == null) return;
        askedNotif = true;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4207);
        }
    }
}
