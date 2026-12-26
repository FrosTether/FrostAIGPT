package org.smssecure.smssecure.relay;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;

/** Keeps the rooms' messages for the screens, and runs {@link Rooms} underneath. Safe to call from any thread. */
public final class RoomBook implements Rooms.Host {
  private static final int INVITES = 20, KEPT = 500, MOST_BYTES = 6 * 1024 * 1024;

  /** Must encrypt what it keeps. Read gives null for something never written. */
  public interface Files {
    byte[] read(String name);
    void write(String name, byte[] data);
    void delete(String name);
  }

  public interface Screen { void show(JSONObject event); }

  private final Files files;
  private final Rooms rooms;
  private JSONObject book;
  private volatile Screen screen;
  private volatile boolean online;
  /** The room on screen, whose messages count as read. */
  private String open = "";

  public RoomBook(PhoneKey phone, List<String> nodes, Files files) throws Exception {
    this.files = files;
    byte[] saved = files.read("book");
    book = saved == null ? new JSONObject().put("profile", new JSONObject()).put("rooms", new JSONObject()).put("waiting", new JSONObject()).put("invites", new JSONObject())
        : new JSONObject(new String(saved, Bytes.UTF8));
    rooms = new Rooms(phone, nodes, files.read("state"), this);
  }

  /** Runs until {@link #stop}. */
  public void run() { rooms.run(); }
  public void stop() { rooms.stop(); }
  public void screen(Screen screen) { this.screen = screen; }

  /** Everything the home screen shows. */
  public synchronized String snapshot() throws JSONException {
    return new JSONObject(book.toString()).put("self", rooms.self()).put("address", rooms.address()).put("online", online).toString();
  }

  public synchronized String history(String room) throws JSONException { return log(room).toString(); }

  /** One thing the person did on a screen. Throws if it makes no sense. */
  public synchronized void act(JSONObject what) throws JSONException {
    String room = what.optString("room");
    switch (what.getString("do")) {
      case "profile":
        book.put("profile", what.getJSONObject("profile"));
        rooms.profile(what.getJSONObject("profile"));
        break;
      case "create": rooms.create(name(what), pin(what)); return;
      case "join": {
        RoomCode code = RoomCode.parse(what.getString("code"));
        if (code == null) throw new JSONException("Not a room code");
        book.getJSONObject("waiting").put(code.text(), "looking");
        rooms.join(code, pin(what));
        break;
      }
      case "cancel": {
        RoomCode code = RoomCode.parse(what.getString("code"));
        if (code == null) return;
        book.getJSONObject("waiting").remove(code.text());
        rooms.cancelJoin(code);
        break;
      }
      case "accept": case "decline": {
        JSONObject invite = (JSONObject) book.getJSONObject("invites").remove(what.getString("code"));
        if (invite == null) return;
        if (what.getString("do").equals("accept")) {
          book.getJSONObject("waiting").put(what.getString("code"), "looking");
          rooms.accept(RoomCode.parse(what.getString("code")), invite.getString("proof"));
        }
        break;
      }
      case "invite":
        if (!what.getString("address").matches("[0-9a-f]{64}")) throw new JSONException("Bad address");
        rooms.invite(room, what.getString("address"));
        return;
      case "say": {
        if (!book.getJSONObject("rooms").has(room)) return;
        String id = Bytes.hex(Bytes.random(16));
        rooms.say(room, id, what.getJSONObject("body"));
        event(new JSONObject().put("event", "message").put("room", room).put("from", rooms.self()).put("id", id)
            .put("at", System.currentTimeMillis() / 1000).put("body", what.getJSONObject("body")));
        return;
      }
      case "open":
        open = room;
        if (!book.getJSONObject("rooms").has(room)) return;
        book.getJSONObject("rooms").getJSONObject(room).put("unread", 0);
        break;
      case "leave": rooms.leave(room); return;
      case "close": rooms.close(room); return;
      case "rename": rooms.rename(room, name(what)); return;
      case "remove": rooms.remove(room, what.getString("member"), pin(what)); return;
      case "pin": rooms.newPin(room, pin(what)); return;
      default: throw new JSONException("Unknown action");
    }
    keep();
  }

  private static String name(JSONObject what) throws JSONException {
    String name = what.getString("name").trim();
    if (name.isEmpty() || name.length() > 60) throw new JSONException("Bad name");
    return name;
  }
  private static String pin(JSONObject what) throws JSONException {
    if (!RoomCode.goodPin(what.getString("pin"))) throw new JSONException("Bad PIN");
    return what.getString("pin");
  }

  @Override public synchronized void event(JSONObject e) {
    try {
      JSONObject all = book.getJSONObject("rooms"), waiting = book.getJSONObject("waiting");
      String id = e.optString("room"), kind = e.getString("event");
      switch (kind) {
        case "room": {
          JSONObject known = all.optJSONObject(id), next = new JSONObject(e.toString());
          next.remove("event");
          next.put("unread", known == null ? 0 : known.optInt("unread")).put("last", known == null ? null : known.optJSONObject("last"));
          all.put(id, next);
          waiting.remove(e.getString("code"));
          book.getJSONObject("invites").remove(e.getString("code"));
          break;
        }
        case "message": {
          JSONObject room = all.optJSONObject(id);
          if (room == null) return;
          JSONArray log = log(id);
          for (int i = 0; i < log.length(); i++) if (log.getJSONObject(i).getString("id").equals(e.getString("id"))) return;
          JSONObject message = new JSONObject().put("id", e.getString("id")).put("from", e.getString("from")).put("at", e.getLong("at")).put("body", e.getJSONObject("body"));
          log.put(message);
          files.write("log-" + id, trimmed(log));
          boolean reaction = e.getJSONObject("body").has("react");
          if (!reaction) {
            // Pictures stay in the log; the home screen only needs a line of text.
            String text = e.getJSONObject("body").has("image") ? "Picture" : e.getJSONObject("body").optString("text");
            room.put("last", new JSONObject().put("from", e.getString("from")).put("at", e.getLong("at")).put("text", text.length() > 120 ? text.substring(0, 120) : text));
            if (!e.getString("from").equals(rooms.self()) && !id.equals(open)) room.put("unread", room.optInt("unread") + 1);
          }
          break;
        }
        case "invite": {
          JSONObject invites = book.getJSONObject("invites");
          if (invites.length() >= INVITES && !invites.has(e.getString("code")) || waiting.has(e.getString("code"))) return;
          invites.put(e.getString("code"), new JSONObject().put("name", e.getString("name")).put("by", e.getString("by")).put("proof", e.getString("proof")));
          break;
        }
        case "waiting": case "notfound":
          if (waiting.has(e.getString("code"))) waiting.put(e.getString("code"), kind.equals("waiting") ? "asked" : "notfound");
          break;
        case "refused":
          waiting.remove(e.getString("code"));
          break;
        case "left": case "closed": case "removed": {
          JSONObject gone = (JSONObject) all.remove(id);
          files.delete("log-" + id);
          if (gone != null) e.put("name", gone.optString("name"));
          break;
        }
        default:
      }
      keep();
      Screen s = screen;
      if (s != null) s.show(e);
    } catch (JSONException impossible) {
      throw new IllegalStateException(impossible);
    }
  }

  @Override public void save(byte[] state) { files.write("state", state); }

  @Override public void online(boolean online) {
    this.online = online;
    Screen s = screen;
    try { if (s != null) s.show(new JSONObject().put("event", "online").put("online", online)); } catch (JSONException impossible) {}
  }

  private JSONArray log(String room) throws JSONException {
    // Room ids name files, so nothing else may get this far.
    if (!room.matches("[0-9a-f]{32}")) return new JSONArray();
    byte[] saved = files.read("log-" + room);
    return saved == null ? new JSONArray() : new JSONArray(new String(saved, Bytes.UTF8));
  }

  /** The newest messages that fit, so pictures can't fill the phone. */
  private static byte[] trimmed(JSONArray log) throws JSONException {
    int from = log.length();
    long size = 0;
    while (from > 0 && log.length() - from < KEPT) {
      size += log.getJSONObject(from - 1).toString().length();
      if (size > MOST_BYTES) break;
      from--;
    }
    JSONArray kept = new JSONArray();
    for (int i = from; i < log.length(); i++) kept.put(log.get(i));
    return kept.toString().getBytes(Bytes.UTF8);
  }

  private void keep() { files.write("book", book.toString().getBytes(Bytes.UTF8)); }
}
