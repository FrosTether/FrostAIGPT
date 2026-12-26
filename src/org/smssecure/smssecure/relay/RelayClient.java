package org.smssecure.smssecure.relay;

import org.bouncycastle.util.encoders.Base64;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.TimeUnit;

import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * Talks to the relay (server/relay/PROTOCOL.md). It carries sealed bytes only: sealing happens before this class,
 * and nothing here falls back to readable text. Every method blocks, so call them off the main thread.
 */
public final class RelayClient {
  private static final String PROTOCOL = "frosted-relay-v1\n";
  private static final MediaType BYTES = MediaType.parse("application/octet-stream");

  private final HttpUrl      base;
  private final PhoneKey     phone;
  private final OkHttpClient http;

  public RelayClient(String base, PhoneKey phone) {
    this.base  = HttpUrl.parse(base);
    this.phone = phone;
    this.http  = new OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
        .pingInterval(5, TimeUnit.MINUTES).followRedirects(false).build();
  }

  /** The relay said no. {@link #error} is its short name for the reason. */
  public static final class Refused extends IOException {
    public final int status, retryAfter, triesLeft;
    public final String error;

    Refused(int status, JSONObject body) {
      super("Relay refused: " + status + " " + body.optString("error"));
      this.status     = status;
      this.error      = body.optString("error");
      this.retryAfter = body.optInt("retryAfter");
      this.triesLeft  = body.optInt("triesLeft", -1);
    }
  }

  /** One delivery. {@link #room} and {@link #sender} are null outside rooms. */
  public static final class Message {
    /** Relay events are readable JSON: joined, left, removed, changed, closed. */
    public final boolean event;
    /** Number to confirm once the message is stored, or 0 if it doesn't need that. */
    public final long seq;
    public final long at;
    public final String id, via, room, sender;
    public final byte[] data;

    Message(JSONObject json) throws JSONException {
      event  = "event".equals(json.getString("type"));
      seq    = json.optLong("seq");
      at     = json.getLong("at");
      id     = json.getString("id");
      via    = json.getString("via");
      room   = json.isNull("room") ? null : json.getString("room");
      sender = json.isNull("sender") ? null : json.getString("sender");
      data   = Base64.decode(json.getString("data"));
    }
  }

  public interface Listener {
    /** Connected. {@code enrolled} is false if the relay has forgotten this phone and needs its tokens again. */
    void ready(boolean enrolled);
    /** Return true once the message is safely stored; otherwise it comes again on the next connection. */
    boolean received(Message message);
    /** The connection ended; reconnect after a pause unless {@code replaced} by a newer one. */
    void closed(boolean replaced);
  }

  public static String newToken()             { return Bytes.hex(Bytes.random(32)); }
  public static String newMessageId()         { return Bytes.hex(Bytes.random(16)); }
  public static String tokenHash(String token) { return Bytes.hex(Bytes.sha256(token.getBytes(Bytes.UTF8))); }

  /** This phone's address at the relay. */
  public String deviceId() throws Exception { return Bytes.hex(Bytes.sha256(phone.publicKey())); }

  // ---- this phone ----

  public void tokens(List<String> add, List<String> remove) throws Exception {
    signed("POST", "v1/tokens", json("add", hashes(add), "remove", hashes(remove)), null);
  }
  public void allow(String token) throws Exception { tokens(Collections.singletonList(token), Collections.<String>emptyList()); }
  public void block(String token) throws Exception { tokens(Collections.<String>emptyList(), Collections.singletonList(token)); }

  public void setProfile(byte[] sealed) throws Exception { signed("PUT", "v1/profile", sealed, null); }
  public void deleteDevice() throws Exception { signed("DELETE", "v1/device", new byte[0], null); }

  // ---- someone else's phone ----

  public void send(String device, String token, String messageId, long ttlSeconds, byte[] sealed) throws Exception {
    Request.Builder request = new Request.Builder().url(at("v1/send/" + device)).post(RequestBody.create(BYTES, sealed))
        .header("authorization", "Bearer " + token);
    call(envelope(request, messageId, ttlSeconds).build());
  }

  public byte[] profile(String device, String token) throws Exception {
    return call(new Request.Builder().url(at("v1/profile/" + device)).header("authorization", "Bearer " + token).build());
  }

  // ---- rooms ----

  public JSONObject createRoom(String room, String proofHash, String card, String token) throws Exception {
    return object(signed("PUT", "v1/rooms/" + room, json("proofHash", proofHash, "card", card, "token", token), null));
  }
  public JSONObject joinRoom(String room, String proof, String token) throws Exception {
    return object(signed("POST", "v1/rooms/" + room + "/join", json("proof", proof, "token", token), null));
  }
  public JSONObject room(String room) throws Exception { return object(signed("GET", "v1/rooms/" + room, new byte[0], null)); }

  /** Owner only. Leave out what stays the same by passing null. */
  public JSONObject changeRoom(String room, String proofHash, String card, String remove) throws Exception {
    return object(signed("PATCH", "v1/rooms/" + room, json("proofHash", proofHash, "card", card, "remove", remove), null));
  }
  public void leaveRoom(String room) throws Exception { signed("POST", "v1/rooms/" + room + "/leave", new byte[0], null); }
  public void closeRoom(String room) throws Exception { signed("DELETE", "v1/rooms/" + room, new byte[0], null); }

  /** Returns how many members' queues could not take the message. */
  public int sendToRoom(String room, String messageId, long ttlSeconds, byte[] sealed) throws Exception {
    Request.Builder extra = envelope(new Request.Builder(), messageId, ttlSeconds);
    return object(signed("POST", "v1/rooms/" + room + "/send", sealed, extra)).getInt("missed");
  }

  // ---- the live connection ----

  public WebSocket connect(final Listener listener) throws Exception {
    final String device = deviceId();
    return http.newWebSocket(new Request.Builder().url(at("v1/socket/" + device)).build(), new WebSocketListener() {
      private boolean over;

      @Override public void onMessage(WebSocket socket, String text) {
        try {
          JSONObject json = new JSONObject(text);
          String type = json.getString("type");
          if (type.equals("challenge")) {
            byte[] lines = ("SOCKET\n" + host() + "\n" + device + "\n" + json.getString("challenge")).getBytes(Bytes.UTF8);
            socket.send(new JSONObject().put("type", "auth").put("key", Base64.toBase64String(phone.publicKey()))
                .put("signature", Base64.toBase64String(phone.sign(PROTOCOL, lines))).toString());
          } else if (type.equals("ready")) {
            listener.ready(json.getBoolean("enrolled"));
          } else if (type.equals("message") || type.equals("event")) {
            Message message = new Message(json);
            if (listener.received(message) && message.seq > 0) {
              socket.send(new JSONObject().put("type", "ack").put("seq", new JSONArray().put(message.seq)).toString());
            }
          }
        } catch (Exception e) {
          socket.cancel(); // reported by onFailure
        }
      }
      @Override public void onClosing(WebSocket socket, int code, String reason) { socket.close(1000, null); end(code == 4004); }
      @Override public void onFailure(WebSocket socket, Throwable t, Response response) { end(false); }

      private synchronized void end(boolean replaced) {
        if (over) return;
        over = true;
        listener.closed(replaced);
      }
    });
  }

  // ---- inside ----

  private String host() { return base.port() == HttpUrl.defaultPort(base.scheme()) ? base.host() : base.host() + ":" + base.port(); }
  private HttpUrl at(String path) { return base.newBuilder().addPathSegments(path).build(); }

  private static Request.Builder envelope(Request.Builder request, String messageId, long ttlSeconds) {
    return request.header("x-frosted-id", messageId).header("x-frosted-ttl", Long.toString(ttlSeconds));
  }

  private byte[] signed(String method, String path, byte[] body, Request.Builder extra) throws Exception {
    HttpUrl url  = at(path);
    String  time = Long.toString(System.currentTimeMillis());
    String lines = method + "\n" + host() + "\n" + url.encodedPath() + "\n" + time + "\n" + Bytes.hex(Bytes.sha256(body));
    Request.Builder request = (extra == null ? new Request.Builder() : extra).url(url)
        .method(method, method.equals("GET") || (method.equals("DELETE") && body.length == 0) ? null : RequestBody.create(BYTES, body))
        .header("x-frosted-key", Base64.toBase64String(phone.publicKey()))
        .header("x-frosted-time", time)
        .header("x-frosted-signature", Base64.toBase64String(phone.sign(PROTOCOL, lines.getBytes(Bytes.UTF8))));
    return call(request.build());
  }

  private byte[] call(Request request) throws IOException {
    try (Response response = http.newCall(request).execute()) {
      byte[] body = response.body() == null ? new byte[0] : response.body().bytes();
      if (response.isSuccessful()) return body;
      JSONObject reason;
      try { reason = object(body); } catch (JSONException e) { reason = new JSONObject(); }
      throw new Refused(response.code(), reason);
    }
  }

  private static JSONObject object(byte[] body) throws JSONException { return new JSONObject(new String(body, Bytes.UTF8)); }

  private static JSONArray hashes(List<String> tokens) {
    JSONArray hashes = new JSONArray();
    for (String token : tokens) hashes.put(tokenHash(token));
    return hashes;
  }

  private static byte[] json(Object... pairs) throws JSONException {
    JSONObject json = new JSONObject();
    for (int i = 0; i < pairs.length; i += 2) if (pairs[i + 1] != null) json.put((String) pairs[i], pairs[i + 1]);
    return json.toString().getBytes(Bytes.UTF8);
  }
}
