package org.smssecure.smssecure.relay;

import java.io.BufferedInputStream;
import java.io.Closeable;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.BufferUnderflowException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Queue;

/** One connection to a Qore relay node, in Levin frames. For use by one thread. */
final class QoreNode implements Closeable {
  private static final long   SIGNATURE = 0x0101010101012101L;
  private static final int    LIMIT = 4 * 1024 * 1024, PATIENCE = 30_000;
  private static final byte[] NETWORK = "QORE-FROZEN-MSG1".getBytes(Bytes.UTF8);
  private static final int    HANDSHAKE = 1001, TIMED_SYNC = 1002, MESSAGES = 2002, SCAN = 2004, FETCH = 2005, SUBSCRIBE = 2006, NEW_HEADER = 2007;

  static final int FETCH_MAX = 64, SCAN_MAX = 1000;

  static final class Header {
    long seq;
    byte[] id = new byte[32], once = new byte[32];
    byte tag;
  }

  private static final class Frame { int command; boolean reply; byte[] body; }

  private final Socket socket = new Socket();
  private final DataInputStream in;
  private final Queue<Header> notices = new ArrayDeque<>();
  /** Which pool the node's numbers belong to. */
  final long pool;

  QoreNode(String host, int port) throws IOException {
    try {
      socket.connect(new InetSocketAddress(host, port), 15_000);
      socket.setTcpNoDelay(true);
      socket.setSoTimeout(PATIENCE);
      in = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
      ByteBuffer hello = ask(HANDSHAKE, little(29).put(NETWORK).putInt(1).put((byte) 0).putLong(0).array());
      byte[] network = new byte[16];
      hello.get(network);
      if (!java.util.Arrays.equals(network, NETWORK) || hello.getInt() != 1) throw new IOException("Another network");
      hello.position(29);
      pool = hello.getLong();
    } catch (BufferUnderflowException e) {
      close();
      throw new IOException("Not a Qore relay");
    } catch (IOException e) {
      close();
      throw e;
    }
  }

  /** 0 when stored. The other numbers are in docs/RELAY.md. */
  int send(byte[] packet) throws IOException {
    ByteBuffer status = ask(MESSAGES, little(4 + packet.length).putInt(packet.length).put(packet).array());
    if (!status.hasRemaining()) throw new IOException("No status");
    return status.get();
  }

  /** Headers after a number, oldest first. Empty when there are no more. */
  List<Header> scan(long after) throws IOException {
    ByteBuffer body = ask(SCAN, little(10).putLong(after).putShort((short) SCAN_MAX).array());
    List<Header> found = new ArrayList<>();
    try {
      body.get();
      while (body.hasRemaining()) found.add(header(body));
    } catch (BufferUnderflowException e) {
      throw new IOException("Broken scan");
    }
    return found;
  }

  /** The messages it still has, in the order asked. Big ones may need asking again. */
  List<byte[]> fetch(List<byte[]> ids) throws IOException {
    ByteBuffer ask = little(32 * ids.size());
    for (byte[] id : ids) ask.put(id);
    ByteBuffer body = ask(FETCH, ask.array());
    List<byte[]> found = new ArrayList<>();
    try {
      while (body.hasRemaining()) {
        int length = body.getInt();
        if (length < 0 || length > body.remaining()) throw new IOException("Broken list");
        byte[] packet = new byte[length];
        body.get(packet);
        found.add(packet);
      }
    } catch (BufferUnderflowException e) {
      throw new IOException("Broken list");
    }
    return found;
  }

  void subscribe() throws IOException { ask(SUBSCRIBE, new byte[0]); }
  void keepAlive() throws IOException { ask(TIMED_SYNC, new byte[0]); }

  /** The next new message's header, or null if none came in time. */
  Header next(int millis) throws IOException {
    if (notices.isEmpty()) {
      Frame frame = read(millis);
      if (frame == null) return null;
      keep(frame);
    }
    return notices.poll();
  }

  @Override public void close() {
    try { socket.close(); } catch (IOException ignored) {}
  }

  private ByteBuffer ask(int command, byte[] body) throws IOException {
    ByteBuffer out = little(33 + body.length);
    out.putLong(SIGNATURE).putLong(body.length).put((byte) 1).putInt(command).putInt(0).putInt(1).putInt(1).put(body);
    socket.getOutputStream().write(out.array());
    while (true) {
      Frame frame = read(PATIENCE);
      if (frame == null) throw new SocketTimeoutException("No answer");
      if (frame.reply && frame.command == command) return ByteBuffer.wrap(frame.body).order(ByteOrder.LITTLE_ENDIAN);
      keep(frame);
    }
  }

  private void keep(Frame frame) throws IOException {
    if (frame.command != NEW_HEADER) return;
    try {
      notices.add(header(ByteBuffer.wrap(frame.body).order(ByteOrder.LITTLE_ENDIAN)));
    } catch (BufferUnderflowException e) {
      throw new IOException("Broken header");
    }
  }

  /** Null if nothing starts to arrive in time. */
  private Frame read(int millis) throws IOException {
    byte[] head = new byte[33];
    socket.setSoTimeout(millis);
    try {
      int first = in.read();
      if (first < 0) throw new IOException("The node hung up");
      head[0] = (byte) first;
    } catch (SocketTimeoutException e) {
      return null;
    }
    socket.setSoTimeout(PATIENCE);
    in.readFully(head, 1, 32);
    ByteBuffer h = ByteBuffer.wrap(head).order(ByteOrder.LITTLE_ENDIAN);
    long signature = h.getLong(), length = h.getLong();
    h.get();
    Frame frame = new Frame();
    frame.command = h.getInt();
    h.getInt();
    frame.reply = h.getInt() == 2;
    if (signature != SIGNATURE || length < 0 || length > LIMIT || h.getInt() != 1) throw new IOException("Not a Levin frame");
    frame.body = new byte[(int) length];
    in.readFully(frame.body);
    return frame;
  }

  private static Header header(ByteBuffer in) {
    Header h = new Header();
    h.seq = in.getLong();
    in.get(h.id);
    in.getInt();
    in.get(h.once);
    h.tag = in.get();
    in.getInt();
    return h;
  }

  private static ByteBuffer little(int size) { return ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN); }
}
