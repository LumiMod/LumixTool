package tools.lumix.mobile;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.view.Display;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewAssetLoader;
import org.json.JSONObject;

final class MobileView extends WebView {
    static final int PICK_FILE = 1;
    static final int SAVE_JSON = 2;
    static final int PICK_FIRMWARE = 3;
    static final int SAVE_CALIBRATION_ZIP = 4;
    static final int SAVE_RAM_DUMP = 5;
    static final int SAVE_FIRMWARE_SD = 6;
    static final int PICK_SD_TREE = 7;

    interface RpcHandler {
        void onInvoke(String requestId, String method, String payloadJson);
    }

    private ValueCallback<Uri[]> picker;
    private final HomeCameraMotion motion;
    private boolean motionInFlight;
    private boolean resumed;
    private boolean destroyed;

    MobileView(Activity activity, RpcHandler rpcHandler) {
        super(activity);
        motion = new HomeCameraMotion(HomeCameraMotion.sensors(activity), this::emitPose);
        setBackgroundColor(activity.getColor(R.color.lumix_surface));
        getSettings().setJavaScriptEnabled(true);
        getSettings().setDomStorageEnabled(true);
        getSettings().setAllowFileAccess(false);
        getSettings().setAllowContentAccess(false);
        // Network access belongs to the native official download flow only.
        getSettings().setBlockNetworkLoads(true);
        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(activity)).build();
        setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
                motion.setRequested(false);
                motionInFlight = false;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assets.shouldInterceptRequest(request.getUrl());
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
        });
        setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result,
                                                       FileChooserParams params) {
                finishPicker(Activity.RESULT_CANCELED, null);
                picker = result;
                // CUBE and VLT have no standard Android MIME type.
                String[] accepted = params.getAcceptTypes();
                boolean audio = accepted != null && accepted.length == 1 && "audio/*".equals(accepted[0]);
                Intent choose = new Intent(Intent.ACTION_OPEN_DOCUMENT).setType(audio ? "audio/*" : "*/*")
                        .addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    activity.startActivityForResult(choose, PICK_FILE);
                } catch (ActivityNotFoundException error) {
                    finishPicker(Activity.RESULT_CANCELED, null);
                }
                return true;
            }
        });
        addJavascriptInterface(new Object() {
            @JavascriptInterface
            public boolean setCameraMotionEnabled(boolean enabled) {
                if (!motion.supported()) return false;
                // The bridge runs off the UI thread. Keep subscription changes on the main thread.
                return post(() -> {
                    if (destroyed) return;
                    setMotionForeground(resumed);
                    motion.setRequested(enabled);
                });
            }

            @JavascriptInterface
            public void invoke(String requestId, String method, String payloadJson) {
                rpcHandler.onInvoke(requestId, method, payloadJson);
            }

            @JavascriptInterface
            public void readCamera() {
                rpcHandler.onInvoke("", "status", "{}");
            }
        }, "LumixAndroid");
        loadUrl("https://appassets.androidplatform.net/assets/index.html");
    }

    void setMotionForeground(boolean foreground) {
        resumed = foreground;
        boolean active = motion.isActive();
        motion.setForeground(foreground && ValueAnimator.areAnimatorsEnabled());
        if (active && !motion.isActive()) {
            evaluateJavascript(motionEvent("{reset:true}"), null);
        }
    }

    private static String motionEvent(String fields) {
        return "window.dispatchEvent(new CustomEvent('lumix-camera-motion',{detail:" + fields + "}))";
    }

    private void emitPose(long session, float x, float y, float z, float w) {
        if (!ValueAnimator.areAnimatorsEnabled()) {
            setMotionForeground(resumed);
            return;
        }
        Display display = getDisplay();
        if (motionInFlight || display == null) return;
        motionInFlight = true;
        String detail = "{session:" + session + ",rotation:" + (90 * display.getRotation()) +
                ",x:" + x + ",y:" + y + ",z:" + z + ",w:" + w + "}";
        evaluateJavascript(motionEvent(detail), unused -> motionInFlight = false);
    }

    void finishPicker(int result, Intent data) {
        if (picker == null) return;
        Uri uri = result == Activity.RESULT_OK && data != null ? data.getData() : null;
        picker.onReceiveValue(uri != null && "content".equals(uri.getScheme()) ? new Uri[]{uri} : null);
        picker = null;
    }

    void resolve(String requestId, JSONObject result) {
        if (requestId == null || requestId.isEmpty()) return;
        String payload = result != null ? result.toString() : "{\"ok\":false}";
        evaluateJavascript("window.__lumixResolve&&window.__lumixResolve("
                + JSONObject.quote(requestId) + "," + payload + ")", null);
    }

    void emitEvent(String eventName, JSONObject detail) {
        String payload = detail != null ? detail.toString() : "{}";
        evaluateJavascript("window.dispatchEvent(new CustomEvent("
                + JSONObject.quote(eventName) + ",{detail:" + payload + "}))", null);
    }

    @Override public void destroy() {
        destroyed = true;
        motion.setRequested(false);
        finishPicker(Activity.RESULT_CANCELED, null);
        super.destroy();
    }
}
