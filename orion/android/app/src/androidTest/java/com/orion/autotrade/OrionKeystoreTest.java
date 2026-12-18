package com.orion.autotrade;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;
import android.security.keystore.KeyProperties;
import android.security.keystore.KeyProtection;
import android.security.keystore.KeyGenParameterSpec;
import java.security.KeyStore;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@RunWith(AndroidJUnit4.class)
public class OrionKeystoreTest {
    @Test public void legacyP256ImportsWithoutChangingPublicKeyAndNeverExportsPrivateKey() throws Exception {
        String alias = "orion.test.import." + UUID.randomUUID();
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        try {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
            generator.initialize(new ECGenParameterSpec("secp256r1"));
            KeyPair legacy = generator.generateKeyPair();
            Certificate certificate = OrionKeyEncoding.certificate(legacy.getPrivate(), legacy.getPublic());
            store.setEntry(alias, new KeyStore.PrivateKeyEntry(legacy.getPrivate(), new Certificate[]{certificate}),
                    new KeyProtection.Builder(KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY).setDigests(KeyProperties.DIGEST_SHA256).build());
            KeyStore reopened = KeyStore.getInstance("AndroidKeyStore");
            reopened.load(null);
            assertNull(reopened.getKey(alias, null).getEncoded());
            assertArrayEquals(legacy.getPublic().getEncoded(), reopened.getCertificate(alias).getPublicKey().getEncoded());
            byte[] nonce = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".getBytes("UTF-8");
            Signature signer = Signature.getInstance("SHA256withECDSA");
            signer.initSign((java.security.PrivateKey)reopened.getKey(alias, null));
            signer.update(nonce);
            byte[] der = signer.sign();
            assertEquals(64, OrionKeyEncoding.p1363(der).length);
            Signature verifier = Signature.getInstance("SHA256withECDSA");
            verifier.initVerify(legacy.getPublic());
            verifier.update(nonce);
            assertTrue(verifier.verify(der));
        } finally { if (store.containsAlias(alias)) store.deleteEntry(alias); }
    }

    @Test public void nativeVaultSurvivesReloadAndRejectsTampering() throws Exception {
        String alias = "orion.test.vault." + UUID.randomUUID();
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        try {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            generator.generateKey();
            SecretKey key = (SecretKey)store.getKey(alias, null);
            assertNull(key.getEncoded());
            Cipher encrypt = Cipher.getInstance("AES/GCM/NoPadding");
            encrypt.init(Cipher.ENCRYPT_MODE, key);
            byte[] encrypted = encrypt.doFinal("synthetic-token-not-real".getBytes("UTF-8"));
            KeyStore reopened = KeyStore.getInstance("AndroidKeyStore"); reopened.load(null);
            Cipher decrypt = Cipher.getInstance("AES/GCM/NoPadding");
            decrypt.init(Cipher.DECRYPT_MODE, reopened.getKey(alias, null), new GCMParameterSpec(128, encrypt.getIV()));
            assertEquals("synthetic-token-not-real", new String(decrypt.doFinal(encrypted), "UTF-8"));
            encrypted[encrypted.length - 1] ^= 1;
            decrypt.init(Cipher.DECRYPT_MODE, reopened.getKey(alias, null), new GCMParameterSpec(128, encrypt.getIV()));
            try { decrypt.doFinal(encrypted); fail("tampered token accepted"); }
            catch (javax.crypto.AEADBadTagException expected) { }
        } finally { if (store.containsAlias(alias)) store.deleteEntry(alias); }
    }
}
