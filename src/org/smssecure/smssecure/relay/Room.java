package org.smssecure.smssecure.relay;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** What one phone knows about a room. The members keep it in step between themselves; no node takes part. See tools/relay/ROOMS.md. */
final class Room {
  static final int WRONG_PINS = 20;

  static final class Member {
    byte[] key, address;
    JSONObject profile;

    String id() { return Bytes.hex(Bytes.sha256(key)); }

    JSONObject json() throws JSONException {
      return new JSONObject().put("key", Bytes.text(key)).put("address", Bytes.text(address)).put("profile", profile);
    }

    static Member of(byte[] key, byte[] address, JSONObject profile) throws JSONException {
      if (address.length != 32) throw new JSONException("Bad address");
      Member m = new Member();
      m.key = key; m.address = address; m.profile = profile == null ? new JSONObject() : profile;
      return m;
    }

    static Member of(JSONObject json) throws JSONException {
      return of(Bytes.fromText(json.getString("key")), Bytes.fromText(json.getString("address")), json.optJSONObject("profile"));
    }
  }

  /** Someone who asked to come in and waits for a member's phone to answer. */
  static final class Knock {
    String request;
    Member member;
    boolean right;
    long answerAt;
  }

  /** A key the room used before, still read for messages from phones that hadn't heard of the new one. */
  static final class OldKey { ViewKey key; long until; /** Whether people let in under it still count. */ boolean joins; }

  String id, name, owner;
  /** Rises each time the owner changes the room's keys. */
  int turn;
  ViewKey messages, invite;
  byte[] proof;
  int wrong;
  /** When the invite notice was last posted, by anyone. */
  long noticed;
  final Map<String, Member> members = new LinkedHashMap<>();
  final List<OldKey> old = new ArrayList<>();
  final Map<String, Knock> knocks = new LinkedHashMap<>();

  RoomCode code() { return RoomCode.of(invite.address); }
  boolean open() { return wrong < WRONG_PINS; }
  boolean rightPin(byte[] tried) { return MessageDigest.isEqual(proof, tried); }

  /** Everything a member needs. Only ever sent to one phone's own address. */
  JSONObject keys() throws JSONException {
    JSONArray all = new JSONArray();
    for (Member m : members.values()) all.put(m.json());
    return new JSONObject().put("room", id).put("name", name).put("owner", owner).put("turn", turn).put("messages", Bytes.text(messages.secret()))
        .put("invite", Bytes.text(invite.secret())).put("proof", Bytes.text(proof)).put("wrong", wrong).put("noticed", noticed).put("members", all);
  }

  static Room fromKeys(JSONObject json) throws JSONException {
    Room room = new Room();
    room.id = json.getString("room");
    if (!room.id.matches("[0-9a-f]{32}")) throw new JSONException("Bad room id");
    room.name = json.getString("name");
    room.owner = json.getString("owner");
    room.turn = json.getInt("turn");
    room.messages = new ViewKey(Bytes.fromText(json.getString("messages")));
    room.invite = new ViewKey(Bytes.fromText(json.getString("invite")));
    room.proof = Bytes.fromText(json.getString("proof"));
    room.wrong = json.getInt("wrong");
    room.noticed = json.getLong("noticed");
    JSONArray all = json.getJSONArray("members");
    for (int i = 0; i < all.length(); i++) {
      Member m = Member.of(all.getJSONObject(i));
      room.members.put(m.id(), m);
    }
    return room;
  }

  /** For this phone's own store. */
  JSONObject save() throws JSONException {
    JSONArray before = new JSONArray(), waiting = new JSONArray();
    for (OldKey o : old) before.put(new JSONObject().put("key", Bytes.text(o.key.secret())).put("until", o.until).put("joins", o.joins));
    for (Knock k : knocks.values())
      waiting.put(new JSONObject().put("request", k.request).put("member", k.member.json()).put("right", k.right).put("answerAt", k.answerAt));
    return keys().put("old", before).put("knocks", waiting);
  }

  static Room load(JSONObject json) throws JSONException {
    Room room = fromKeys(json);
    JSONArray before = json.getJSONArray("old"), waiting = json.getJSONArray("knocks");
    for (int i = 0; i < before.length(); i++) {
      OldKey o = new OldKey();
      o.key = new ViewKey(Bytes.fromText(before.getJSONObject(i).getString("key")));
      o.until = before.getJSONObject(i).getLong("until");
      o.joins = before.getJSONObject(i).getBoolean("joins");
      room.old.add(o);
    }
    for (int i = 0; i < waiting.length(); i++) {
      JSONObject w = waiting.getJSONObject(i);
      Knock k = new Knock();
      k.request = w.getString("request"); k.member = Member.of(w.getJSONObject("member")); k.right = w.getBoolean("right"); k.answerAt = w.getLong("answerAt");
      room.knocks.put(k.request, k);
    }
    return room;
  }
}
