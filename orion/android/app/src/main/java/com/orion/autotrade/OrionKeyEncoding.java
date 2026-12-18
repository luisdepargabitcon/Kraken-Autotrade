package com.orion.autotrade;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Date;
import java.util.TimeZone;

public final class OrionKeyEncoding {
    private OrionKeyEncoding() {}

    public static byte[] p1363(byte[] signature) {
        int[] offset = {0};
        if (read(signature, offset) != 0x30) throw new IllegalArgumentException("invalid_signature");
        int end = length(signature, offset) + offset[0];
        if (end != signature.length) throw new IllegalArgumentException("invalid_signature");
        byte[] raw = new byte[64];
        integer(signature, offset, raw, 0);
        integer(signature, offset, raw, 32);
        if (offset[0] != end) throw new IllegalArgumentException("invalid_signature");
        return raw;
    }

    private static void integer(byte[] source, int[] offset, byte[] target, int targetOffset) {
        if (read(source, offset) != 2) throw new IllegalArgumentException("invalid_signature");
        int size = length(source, offset);
        int end = offset[0] + size;
        if (size < 1 || end > source.length || (source[offset[0]] & 0x80) != 0) throw new IllegalArgumentException("invalid_signature");
        while (size > 1 && source[offset[0]] == 0) { offset[0]++; size--; }
        if (size > 32) throw new IllegalArgumentException("invalid_signature");
        System.arraycopy(source, offset[0], target, targetOffset + 32 - size, size);
        offset[0] = end;
    }

    private static int read(byte[] data, int[] offset) {
        if (offset[0] >= data.length) throw new IllegalArgumentException("invalid_der");
        return data[offset[0]++] & 255;
    }

    private static int length(byte[] data, int[] offset) {
        int size = read(data, offset);
        if (size < 128) return size;
        int bytes = size & 127;
        if (bytes < 1 || bytes > 2) throw new IllegalArgumentException("invalid_der");
        int value = 0;
        for (int i = 0; i < bytes; i++) value = value * 256 + read(data, offset);
        return value;
    }

    public static X509Certificate certificate(PrivateKey privateKey, PublicKey publicKey) throws Exception {
        byte[] algorithm = sequence(new byte[]{6, 8, 42, (byte)134, 72, (byte)206, 61, 4, 3, 2});
        byte[] name = sequence(der(0x31, sequence(new byte[]{6, 3, 85, 4, 3}, der(12, "ORION Device".getBytes(StandardCharsets.UTF_8)))));
        byte[] serial = new byte[16];
        new SecureRandom().nextBytes(serial);
        SimpleDateFormat format = new SimpleDateFormat("yyyyMMddHHmmss'Z'", java.util.Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        long now = System.currentTimeMillis();
        byte[] validity = sequence(der(24, format.format(new Date(now - 86400000L)).getBytes(StandardCharsets.US_ASCII)),
                der(24, format.format(new Date(now + 3650L * 86400000L)).getBytes(StandardCharsets.US_ASCII)));
        byte[] body = sequence(der(0xa0, new byte[]{2, 1, 2}), der(2, new BigInteger(1, serial).toByteArray()),
                algorithm, name, validity, name, publicKey.getEncoded());
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(privateKey);
        signer.update(body);
        byte[] certificate = sequence(body, algorithm, der(3, concat(new byte[]{0}, signer.sign())));
        X509Certificate result = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(certificate));
        result.verify(publicKey);
        return result;
    }

    private static byte[] sequence(byte[]... values) { return der(0x30, concat(values)); }

    private static byte[] concat(byte[]... values) {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        for (byte[] value : values) output.write(value, 0, value.length);
        return output.toByteArray();
    }

    private static byte[] der(int tag, byte[] data) {
        if (data.length > 65535) throw new IllegalArgumentException("der_too_large");
        byte[] length = data.length < 128 ? new byte[]{(byte)data.length}
                : data.length < 256 ? new byte[]{(byte)0x81, (byte)data.length}
                : new byte[]{(byte)0x82, (byte)(data.length >> 8), (byte)data.length};
        return concat(new byte[]{(byte)tag}, length, data);
    }
}
