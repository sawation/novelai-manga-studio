package studio.manga.local;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.plugin.util.HttpRequestHandler;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "MangaNative")
public class MangaNative extends Plugin {
    private static final String KEY_ALIAS = "manga-studio-novelai-v1";
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private OutputStream output;
    private Uri galleryImage;
    private boolean choosingFile;

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("studio-secrets", Activity.MODE_PRIVATE);
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey key = (SecretKey) store.getKey(KEY_ALIAS, null);
        if (key != null || !create) return key;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return generator.generateKey();
    }

    @PluginMethod
    public void tokenStatus(PluginCall call) {
        call.resolve(new JSObject().put("saved", preferences().contains("token")));
    }

    @PluginMethod
    public void setToken(PluginCall call) {
        String token = call.getString("token", "");
        if (!token.matches("[!-~]{12,4096}")) {
            call.reject("Token 格式无效");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            String data = Base64.encodeToString(cipher.doFinal(token.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
            String iv = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP);
            if (!preferences().edit().putString("token", data).putString("iv", iv).commit()) {
                call.reject("无法保存本机凭据");
                return;
            }
            call.resolve();
        } catch (Exception ignored) {
            call.reject("Android Keystore 加密失败");
        }
    }

    @PluginMethod
    public void clearToken(PluginCall call) {
        if (preferences().edit().clear().commit()) call.resolve();
        else call.reject("无法清除本机凭据");
    }

    private String loadToken() throws Exception {
        String value = preferences().getString("token", null);
        if (value == null) return null;
        byte[] iv = Base64.decode(preferences().getString("iv", ""), Base64.DEFAULT);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, iv));
        return new String(cipher.doFinal(Base64.decode(value, Base64.DEFAULT)), StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void novelRequest(PluginCall call) {
        String operation = call.getString("operation", "");
        boolean generate = operation.equals("generate");
        boolean account = operation.equals("account");
        if (!generate && !account && !operation.equals("test")) {
            call.reject("不支持的操作");
            return;
        }
        JSObject payload = call.getObject("payload");
        if (generate) {
            String action = payload == null ? "" : payload.optString("action");
            boolean inpaint = action.equals("infill");
            org.json.JSONObject params = payload == null ? null : payload.optJSONObject("parameters");
            int samples = params == null ? 0 : params.optInt("n_samples");
            String model = "nai-diffusion-5-(full|curated|full-medium)" + (inpaint ? "-inpainting" : "");
            if (!action.matches("generate|img2img|infill") || !payload.optString("model").matches(model)
                || samples < 1 || samples > 4 || (!action.equals("generate") && !(params.opt("image") instanceof String))
                || (inpaint && !(params.opt("mask") instanceof String))) {
                call.reject("仅支持 V5 生图、图生图或局部重绘，每次请求 1–4 张");
                return;
            }
        }
        network.execute(() -> {
            String token;
            try {
                token = loadToken();
            } catch (Exception ignored) {
                call.reject("无法解密 Token，请重新保存");
                return;
            }
            if (token == null) {
                call.reject("请先保存自己的 Persistent API Token");
                return;
            }
            try {
                JSObject headers = new JSObject().put("Authorization", "Bearer " + token)
                    .put("User-Agent", "NovelAI-Manga-Studio/0.1")
                    .put("Accept", generate ? "application/zip" : "application/json").put("Content-Type", "application/json");
                String path = generate ? "/ai/generate-image" : account ? "/user/subscription" : "/user/information";
                JSObject input = new JSObject()
                    .put("url", "https://image.novelai.net" + path)
                    .put("headers", headers).put("connectTimeout", 20000).put("readTimeout", 180000)
                    .put("disableRedirects", true).put("responseType", "arraybuffer");
                if (generate) input.put("data", payload);
                PluginCall request = new PluginCall(null, "MangaNative", "", "novelRequest", input);
                JSObject result = HttpRequestHandler.request(request, generate ? "POST" : "GET", getBridge());
                int status = result.optInt("status");
                String contentType = "";
                JSObject responseHeaders = result.getJSObject("headers", new JSObject());
                Iterator<String> keys = responseHeaders.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    if (key.equalsIgnoreCase("content-type")) contentType = responseHeaders.optString(key);
                }
                String response = "";
                if (generate || account || status >= 400) {
                    String body = result.optString("data", "");
                    boolean isBinary = generate && status >= 200 && status < 300 && !contentType.contains("application/json");
                    response = isBinary ? body : Base64.encodeToString(body.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
                }
                call.resolve(new JSObject().put("status", status).put("contentType", contentType).put("base64", response));
            } catch (Exception ignored) {
                call.reject("无法连接 NovelAI，请检查网络后重试");
            }
        });
    }

    @PluginMethod
    public void beginFile(PluginCall call) {
        if (output != null || choosingFile) {
            call.reject("已有导出正在进行");
            return;
        }
        String mime = call.getString("mime", "application/zip");
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("name", "manga.zip"));
        choosingFile = true;
        try {
            startActivityForResult(call, intent, "fileChosen");
        } catch (Exception ignored) {
            choosingFile = false;
            call.reject("无法打开 Android 文件保存窗口");
        }
    }

    @ActivityCallback
    private void fileChosen(PluginCall call, ActivityResult result) {
        choosingFile = false;
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        try {
            output = getContext().getContentResolver().openOutputStream(result.getData().getData(), "wt");
            if (output == null) call.reject("无法打开所选文件");
            else call.resolve(new JSObject().put("saved", true));
        } catch (Exception ignored) {
            call.reject("无法打开所选文件");
        }
    }

    @PluginMethod
    public void writeFile(PluginCall call) {
        try {
            if (output == null) throw new IllegalStateException();
            output.write(Base64.decode(call.getString("base64", ""), Base64.DEFAULT));
            call.resolve();
        } catch (Exception ignored) {
            call.reject("文件写入失败");
        }
    }

    @PluginMethod
    public void beginGalleryImage(PluginCall call) {
        if (output != null || choosingFile) {
            call.reject("已有导出正在进行");
            return;
        }
        String mime = call.getString("mime", "");
        if (!mime.matches("image/(png|jpeg|webp|gif|avif)")) {
            call.reject("不支持保存这种图片格式");
            return;
        }
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, call.getString("name", "manga.png"));
        values.put(MediaStore.Images.Media.MIME_TYPE, mime);
        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/NovelAI Manga Studio");
        values.put(MediaStore.Images.Media.IS_PENDING, 1);
        try {
            var resolver = getContext().getContentResolver();
            galleryImage = resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values);
            if (galleryImage == null) throw new IllegalStateException();
            output = resolver.openOutputStream(galleryImage, "w");
            if (output == null) throw new IllegalStateException();
            call.resolve();
        } catch (Exception ignored) {
            discardGalleryImage();
            call.reject("无法在相册创建图片");
        }
    }

    private void discardGalleryImage() {
        if (galleryImage == null) return;
        try {
            getContext().getContentResolver().delete(galleryImage, null, null);
        } catch (Exception ignored) {
        } finally {
            galleryImage = null;
        }
    }

    @PluginMethod
    public void closeFile(PluginCall call) {
        try {
            if (output != null) output.close();
            if (galleryImage != null) {
                if (Boolean.TRUE.equals(call.getBoolean("keep", true))) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.IS_PENDING, 0);
                    if (getContext().getContentResolver().update(galleryImage, values, null, null) == 0) {
                        throw new IllegalStateException();
                    }
                    galleryImage = null;
                } else discardGalleryImage();
            }
            call.resolve();
        } catch (Exception ignored) {
            discardGalleryImage();
            call.reject("文件保存失败");
        } finally {
            output = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        network.shutdownNow();
        try {
            if (output != null) output.close();
        } catch (Exception ignored) {}
        output = null;
        discardGalleryImage();
    }
}
