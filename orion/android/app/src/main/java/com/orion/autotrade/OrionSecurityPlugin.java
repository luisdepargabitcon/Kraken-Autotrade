package com.orion.autotrade;

import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.security.keystore.KeyProtection;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.AlgorithmParameters;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPrivateKeySpec;
import java.security.spec.ECPublicKeySpec;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import org.json.JSONObject;

@CapacitorPlugin(name = "OrionSecurity")
public class OrionSecurityPlugin extends Plugin {
    private static final String SIGNING = "orion.device.signing.v1";
    private static final String VAULT = "orion.device.vault.v1";
    private volatile boolean unlocked = false;
    private volatile boolean foreground = true;
    private CancellationSignal biometricRequest;

    private SharedPreferences preferences() { return getContext().getSharedPreferences("orion.security", 0); }

    // FLAG_SECURE retirado por decisión del propietario (01/12/2026): la app
    // permite capturas en primer plano. La privacidad en segundo plano la
    // cubre el bloqueo de sesión (contenido oculto + overlay de desbloqueo).
    @Override public void load() { }

    @Override protected void handleOnResume() { foreground = true; }

    @Override protected void handleOnPause() {
        foreground = false;
        unlocked = false;
        if (biometricRequest != null) biometricRequest.cancel();
        notifyListeners("locked", new JSObject());
    }

    private void requireUnlocked() {
        if (!unlocked || !foreground) throw new SecurityException("device_locked");
    }

    private KeyStore keyStore() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }

    private byte[] random(int length) {
        byte[] bytes = new byte[length];
        new SecureRandom().nextBytes(bytes);
        return bytes;
    }

    private String encode(byte[] value) { return Base64.encodeToString(value, Base64.NO_WRAP); }
    private byte[] decode(String value) { return Base64.decode(value, Base64.DEFAULT); }

    private byte[] pinHash(String pin, byte[] salt) throws Exception {
        if (pin == null || !pin.matches("[0-9]{6,12}")) throw new IllegalArgumentException("pin_requires_6_to_12_digits");
        PBEKeySpec specification = new PBEKeySpec(pin.toCharArray(), salt, 210000, 256);
        try { return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(specification).getEncoded(); }
        finally { specification.clearPassword(); }
    }

    @PluginMethod public void state(PluginCall call) {
        JSObject result = new JSObject();
        result.put("hasPin", preferences().contains("pin.hash"));
        result.put("unlocked", unlocked);
        result.put("biometricEnabled", preferences().getBoolean("biometric", false));
        result.put("retryAfter", Math.max(0, preferences().getLong("pin.blockedUntil", 0) - System.currentTimeMillis()));
        call.resolve(result);
    }

    @PluginMethod public void setupPin(PluginCall call) {
        try {
            if (!foreground) throw new SecurityException("device_locked");
            if (preferences().contains("pin.hash")) requireUnlocked();
            byte[] salt = random(32);
            byte[] hash = pinHash(call.getString("pin"), salt);
            if (!preferences().edit().putString("pin.salt", encode(salt)).putString("pin.hash", encode(hash))
                    .putInt("pin.failures", 0).putLong("pin.blockedUntil", 0).commit()) throw new Exception("persistence_failed");
            if (!foreground) throw new SecurityException("device_locked");
            unlocked = true;
            call.resolve();
        } catch (Exception e) { call.reject("No se pudo configurar el PIN", "pin_setup_failed"); }
    }

    @PluginMethod public void unlockPin(PluginCall call) {
        try {
            long now = System.currentTimeMillis();
            if (!preferences().contains("pin.hash") || preferences().getLong("pin.blockedUntil", 0) > now) {
                call.reject("Espera antes de volver a intentar el PIN", "pin_throttled"); return;
            }
            byte[] salt = decode(preferences().getString("pin.salt", ""));
            byte[] expected = decode(preferences().getString("pin.hash", ""));
            if (!MessageDigest.isEqual(expected, pinHash(call.getString("pin"), salt))) {
                int failures = Math.min(20, preferences().getInt("pin.failures", 0) + 1);
                long delay = failures < 5 ? 0 : Math.min(3600000L, 60000L << Math.min(6, failures - 5));
                if (!preferences().edit().putInt("pin.failures", failures).putLong("pin.blockedUntil", now + delay).commit()) throw new Exception();
                unlocked = false;
                call.reject("PIN no aceptado", "pin_invalid"); return;
            }
            if (!preferences().edit().putInt("pin.failures", 0).putLong("pin.blockedUntil", 0).commit()) throw new Exception();
            if (!foreground) throw new SecurityException("device_locked");
            unlocked = true;
            call.resolve();
        } catch (Exception e) { unlocked = false; call.reject("No se pudo desbloquear ORIÓN", "unlock_failed"); }
    }

    @PluginMethod public void setBiometric(PluginCall call) {
        try {
            requireUnlocked();
            if (!preferences().edit().putBoolean("biometric", Boolean.TRUE.equals(call.getBoolean("enabled"))).commit()) throw new Exception();
            call.resolve();
        } catch (Exception e) { call.reject("No se pudo actualizar la protección", "device_locked"); }
    }

    @PluginMethod public void unlockBiometric(PluginCall call) {
        if (Build.VERSION.SDK_INT < 28 || !preferences().getBoolean("biometric", false)) {
            call.reject("Utiliza tu PIN para desbloquear ORIÓN", "biometric_unavailable"); return;
        }
        getActivity().runOnUiThread(() -> {
            biometricRequest = new CancellationSignal();
            new BiometricPrompt.Builder(getActivity()).setTitle("Desbloquear ORIÓN")
                    .setSubtitle("Protección local del dispositivo")
                    .setNegativeButton("Usar PIN", getContext().getMainExecutor(), (dialog, which) -> call.reject("Utiliza tu PIN", "biometric_cancelled"))
                    .build().authenticate(biometricRequest, getContext().getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                        @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                            if (!foreground || biometricRequest.isCanceled()) { call.reject("ORIÓN sigue bloqueada", "device_locked"); return; }
                            unlocked = true;
                            call.resolve();
                        }
                        @Override public void onAuthenticationError(int code, CharSequence text) {
                            unlocked = false;
                            call.reject("No se pudo confirmar la biometría. Utiliza tu PIN", "biometric_failed");
                        }
                    });
        });
    }

    @PluginMethod public void lock(PluginCall call) { unlocked = false; call.resolve(); }

    @PluginMethod public void ensureKey(PluginCall call) {
        try {
            requireUnlocked();
            KeyStore store = keyStore();
            JSObject legacy = call.getObject("legacy");
            if (!store.containsAlias(SIGNING)) {
                if (legacy != null) {
                    if (!"EC".equals(legacy.getString("kty")) || !"P-256".equals(legacy.getString("crv"))) throw new Exception();
                    AlgorithmParameters parameters = AlgorithmParameters.getInstance("EC");
                    parameters.init(new ECGenParameterSpec("secp256r1"));
                    ECParameterSpec curve = parameters.getParameterSpec(ECParameterSpec.class);
                    byte[] x = Base64.decode(legacy.getString("x"), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
                    byte[] y = Base64.decode(legacy.getString("y"), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
                    byte[] d = Base64.decode(legacy.getString("d"), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
                    if (x.length != 32 || y.length != 32 || d.length != 32) throw new Exception();
                    KeyFactory factory = KeyFactory.getInstance("EC");
                    PrivateKey privateKey = factory.generatePrivate(new ECPrivateKeySpec(new BigInteger(1, d), curve));
                    PublicKey publicKey = factory.generatePublic(new ECPublicKeySpec(new ECPoint(new BigInteger(1, x), new BigInteger(1, y)), curve));
                    Certificate certificate = OrionKeyEncoding.certificate(privateKey, publicKey);
                    store.setEntry(SIGNING, new KeyStore.PrivateKeyEntry(privateKey, new Certificate[]{certificate}),
                            new KeyProtection.Builder(KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY).setDigests(KeyProperties.DIGEST_SHA256).build());
                    java.util.Arrays.fill(d, (byte)0);
                } else {
                    KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
                    generator.initialize(new KeyGenParameterSpec.Builder(SIGNING, KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY)
                            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256).build());
                    generator.generateKeyPair();
                }
            }
            if (store.getKey(SIGNING, null).getEncoded() != null) throw new Exception("exportable_private_key");
            JSObject result = new JSObject();
            result.put("publicKey", encode(store.getCertificate(SIGNING).getPublicKey().getEncoded()));
            result.put("nonExportable", true);
            call.resolve(result);
        } catch (Exception e) { call.reject("No se pudo conservar la clave segura. Los datos anteriores no se han borrado", "key_storage_failed"); }
    }

    @PluginMethod public void sign(PluginCall call) {
        try {
            requireUnlocked();
            String nonce = call.getString("nonce");
            if (nonce == null || !nonce.matches("[0-9a-fA-F]{64}")) throw new Exception();
            Signature signature = Signature.getInstance("SHA256withECDSA");
            signature.initSign((PrivateKey) keyStore().getKey(SIGNING, null));
            signature.update(nonce.getBytes(StandardCharsets.UTF_8));
            JSObject result = new JSObject();
            result.put("signature", encode(OrionKeyEncoding.p1363(signature.sign())));
            call.resolve(result);
        } catch (Exception e) { call.reject("No se pudo firmar el desafío", "signature_failed"); }
    }

    private SecretKey vaultKey() throws Exception {
        KeyStore store = keyStore();
        if (!store.containsAlias(VAULT)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(VAULT, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(VAULT, null);
    }

    @PluginMethod public void writeSession(PluginCall call) {
        try {
            requireUnlocked();
            String value = call.getString("value");
            if (value == null || value.length() > 16384) throw new Exception();
            new JSONObject(value);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, vaultKey());
            String encrypted = encode(cipher.getIV()) + "." + encode(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)));
            if (!preferences().edit().putString("session", encrypted).commit()) throw new Exception();
            call.resolve();
        } catch (Exception e) { call.reject("No se pudo conservar la sesión segura", "session_storage_failed"); }
    }

    @PluginMethod public void readSession(PluginCall call) {
        try {
            requireUnlocked();
            JSObject result = new JSObject();
            String encrypted = preferences().getString("session", null);
            if (encrypted != null) {
                String[] parts = encrypted.split("\\.");
                if (parts.length != 2) throw new Exception();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, vaultKey(), new GCMParameterSpec(128, decode(parts[0])));
                result.put("value", new String(cipher.doFinal(decode(parts[1])), StandardCharsets.UTF_8));
            }
            call.resolve(result);
        } catch (Exception e) { call.reject("No se pudo recuperar la sesión segura. Se conservan los datos para revisar el vínculo", "session_storage_failed"); }
    }

    @PluginMethod public void clearSession(PluginCall call) {
        try {
            requireUnlocked();
            if (!preferences().edit().remove("session").commit()) throw new Exception();
            call.resolve();
        } catch (Exception e) { call.reject("No se pudo cerrar la sesión local", "session_storage_failed"); }
    }
}
