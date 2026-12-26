import com.sun.net.httpserver.HttpServer;

import org.json.JSONArray;
import org.json.JSONObject;
import org.smssecure.smssecure.relay.PhoneKey;
import org.smssecure.smssecure.relay.RoomBook;

import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executors;

/** Stands in for the app's native side, so the rooms screens can be tried in a browser. Usage: UiPhone HTTP_PORT NODE */
public class UiPhone {
  public static void main(String[] args) throws Exception {
    KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
    g.initialize(new ECGenParameterSpec("secp256r1"));
    KeyPair keys = g.generateKeyPair();
    Map<String, byte[]> kept = new HashMap<>();
    JSONArray events = new JSONArray();
    RoomBook book = new RoomBook(new PhoneKey() {
      public byte[] publicKey() { return keys.getPublic().getEncoded(); }
      public byte[] sign(String prefix, byte[] rest) throws Exception {
        Signature s = Signature.getInstance("SHA256withECDSA");
        s.initSign(keys.getPrivate()); s.update(prefix.getBytes("UTF-8")); s.update(rest);
        return s.sign();
      }
    }, Arrays.asList(args[1]), new RoomBook.Files() {
      public synchronized byte[] read(String name) { return kept.get(name); }
      public synchronized void write(String name, byte[] data) { kept.put(name, data); }
      public synchronized void delete(String name) { kept.remove(name); }
    });
    book.screen(e -> { synchronized (events) { events.put(e); } });
    new Thread(book::run).start();
    HttpServer http = HttpServer.create(new InetSocketAddress("127.0.0.1", Integer.parseInt(args[0])), 0);
    http.setExecutor(Executors.newCachedThreadPool());
    http.createContext("/", x -> {
      String path = x.getRequestURI().getPath(), body = new String(x.getRequestBody().readAllBytes(), "UTF-8");
      byte[] out;
      try {
        if (path.equals("/native/act")) { book.act(new JSONObject(body)); out = new byte[0]; }
        else if (path.equals("/native/snapshot")) out = book.snapshot().getBytes("UTF-8");
        else if (path.equals("/native/history")) out = book.history(body).getBytes("UTF-8");
        else if (path.equals("/native/events")) synchronized (events) { out = events.toString().getBytes("UTF-8"); while (events.length() > 0) events.remove(0); }
        else {
          out = Files.readAllBytes(Paths.get("assets/frosted", path.equals("/") ? "index.html" : path.substring(1)));
          x.getResponseHeaders().set("content-type", path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html");
        }
        x.sendResponseHeaders(200, out.length == 0 ? -1 : out.length);
        if (out.length > 0) x.getResponseBody().write(out);
      } catch (Exception e) { x.sendResponseHeaders(500, -1); }
      x.close();
    });
    http.start();
  }
}
