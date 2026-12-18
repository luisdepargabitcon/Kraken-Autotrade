package com.orion.autotrade;

import org.junit.Test;
import static org.junit.Assert.*;
import java.math.BigInteger;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.cert.X509Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;

public class OrionKeyEncodingTest {
    private KeyPair keyPair() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        return generator.generateKeyPair();
    }

    @Test public void importedIdentityCertificatePreservesPublicKey() throws Exception {
        KeyPair pair = keyPair();
        X509Certificate certificate = OrionKeyEncoding.certificate(pair.getPrivate(), pair.getPublic());
        certificate.verify(pair.getPublic());
        certificate.checkValidity();
        assertArrayEquals(pair.getPublic().getEncoded(), certificate.getPublicKey().getEncoded());
    }

    @Test public void derConvertsToP1363WithoutCorruptingRandomIntegers() throws Exception {
        KeyPair pair = keyPair();
        byte[] message = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".getBytes("UTF-8");
        for (int i = 0; i < 128; i++) {
            Signature signer = Signature.getInstance("SHA256withECDSA");
            signer.initSign(pair.getPrivate());
            signer.update(message);
            byte[] der = signer.sign();
            byte[] raw = OrionKeyEncoding.p1363(der);
            assertEquals(64, raw.length);
            byte[] r = new BigInteger(1, Arrays.copyOfRange(raw, 0, 32)).toByteArray();
            byte[] s = new BigInteger(1, Arrays.copyOfRange(raw, 32, 64)).toByteArray();
            byte[] rebuilt = new byte[6 + r.length + s.length];
            rebuilt[0] = 0x30; rebuilt[1] = (byte)(4 + r.length + s.length);
            rebuilt[2] = 2; rebuilt[3] = (byte)r.length;
            System.arraycopy(r, 0, rebuilt, 4, r.length);
            rebuilt[4 + r.length] = 2; rebuilt[5 + r.length] = (byte)s.length;
            System.arraycopy(s, 0, rebuilt, 6 + r.length, s.length);
            Signature verifier = Signature.getInstance("SHA256withECDSA");
            verifier.initVerify(pair.getPublic());
            verifier.update(message);
            assertTrue(verifier.verify(rebuilt));
        }
    }

    @Test public void malformedDerFailsClosed() {
        for (byte[] value : new byte[][]{new byte[0], new byte[]{0x30}, new byte[]{0x30, 0}, new byte[]{0x30, (byte)0x80}, new byte[64]}) {
            try { OrionKeyEncoding.p1363(value); fail("invalid DER accepted"); }
            catch (IllegalArgumentException expected) { }
        }
    }
}
