package tech.finux.wear;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;

/** Narrow, fixed-origin API connection. TLS is validated by Android. */
final class FinuxClient {
    static final String BASE = "https://frozengpt.finux.tech";
    static final String PAIR_URL = BASE + "/wear";
    static final int MAX_RESPONSE = 256 * 1024;
    static class ApiException extends Exception {
        final int status;
        ApiException(int status, String message) { super(message); this.status = status; }
    }
    static String secret() {
        byte[] bytes = new byte[32]; new SecureRandom().nextBytes(bytes);
        return hex(bytes);
    }
    static String hash(String secret) throws Exception {
        return hex(MessageDigest.getInstance("SHA-256").digest(secret.getBytes(StandardCharsets.UTF_8)));
    }
    private static String hex(byte[] bytes) {
        final char[] digits="0123456789abcdef".toCharArray();
        char[] out = new char[bytes.length*2];
        for(int i=0;i<bytes.length;i++){int b=bytes[i]&255;out[2*i]=digits[b>>>4];out[2*i+1]=digits[b&15];}
        return new String(out);
    }
    static JSONObject request(String action, JSONObject body, String token) throws Exception {
        if (!action.matches("start|status|ask|revoke|recent")) throw new IllegalArgumentException("Unknown action");
        HttpURLConnection c = (HttpURLConnection) new URL(BASE+"/api/wear/"+action).openConnection();
        try {
            c.setRequestMethod("POST"); c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);c.setReadTimeout("ask".equals(action)?125000:20000);
            c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json; charset=utf-8");
            c.setRequestProperty("Accept","application/json");c.setRequestProperty("X-Finux-Wear","1");
            if(token!=null)c.setRequestProperty("Authorization","Bearer "+token);
            byte[] payload=body.toString().getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(payload.length);
            try(OutputStream out=c.getOutputStream()){out.write(payload);}
            int status=c.getResponseCode();
            if(status>=300&&status<400)throw new ApiException(status,"Unexpected redirect. Retry later.");
            InputStream stream=status>=400?c.getErrorStream():c.getInputStream();
            ByteArrayOutputStream result=new ByteArrayOutputStream();
            if(stream!=null)try(InputStream in=stream){byte[] buf=new byte[4096];int n;while((n=in.read(buf))!=-1){if(result.size()+n>MAX_RESPONSE)throw new ApiException(status,"Response too large for wrist display.");result.write(buf,0,n);}}
            JSONObject json;
            try{json=new JSONObject(result.toString(StandardCharsets.UTF_8.name()));}
            catch(Exception e){throw new ApiException(status,status==404?"Wear pairing is not yet installed on Frost.it.":"Frost.it returned an unexpected reply.");}
            if(status<200||status>=300)throw new ApiException(status,json.optString("error","HTTP "+status));
            return json;
        } finally {c.disconnect();}
    }
}
