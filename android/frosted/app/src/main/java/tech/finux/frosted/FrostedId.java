package tech.finux.frosted;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Frosted user ID: "@name" plus a short code like FR-7K2Q-9MXD, worked out from the
 * account address so the same account always shows the same ID on every phone.
 */
final class FrostedId {
    private static final char[] ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ".toCharArray();

    private FrostedId() {}

    private static final java.util.regex.Pattern FOTR_ID = java.util.regex.Pattern.compile("FR-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}");

    /** Prefers the fOTR key ID from a sound key; falls back to one worked out from the address. */
    static String forJid(String jid, String fotrId) {
        String base = forJid(jid);
        if (base == null) return null;
        if (fotrId != null && FOTR_ID.matcher(fotrId).matches()) {
            return base.substring(0, base.indexOf(" \u00B7 ")) + " \u00B7 " + fotrId;
        }
        return base;
    }

    /** Returns null when the address doesn't look like name@server. */
    static String forJid(String jid) {
        if (jid == null) return null;
        String bare = jid.trim().toLowerCase(Locale.ROOT);
        int slash = bare.indexOf('/');
        if (slash >= 0) bare = bare.substring(0, slash);
        int at = bare.indexOf('@');
        if (at <= 0 || at == bare.length() - 1 || bare.length() > 320) return null;
        return "@" + bare.substring(0, at) + " \u00B7 " + code(bare);
    }

    static String code(String bareJid) {
        try {
            byte[] h = MessageDigest.getInstance("SHA-256").digest(bareJid.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder("FR-");
            long bits = 0;
            for (int i = 0; i < 5; i++) bits = (bits << 8) | (h[i] & 0xff); // 40 bits = 8 symbols
            for (int i = 7; i >= 0; i--) {
                sb.append(ALPHABET[(int) ((bits >> (i * 5)) & 31)]);
                if (i == 4) sb.append('-');
            }
            return sb.toString();
        } catch (Exception e) {
            return "FR-????-????";
        }
    }
}
