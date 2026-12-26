import org.smssecure.smssecure.crypto.FrostAudio;
import org.smssecure.smssecure.crypto.FrostAudioModem;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

/** Usage, from the repository root: AudioTest WORKDIR. Needs ffmpeg on the PATH to recompress the audio like a chat app would. */
public class AudioTest {
  static final Random RANDOM = new Random(57);
  static Path dir;

  static byte[] random(int n) { byte[] b = new byte[n]; RANDOM.nextBytes(b); return b; }
  static void check(boolean ok, String what) { if (!ok) throw new AssertionError(what); }

  static byte[] identityKey() { byte[] k = random(33); k[0] = 5; return k; }

  static void ffmpeg(String... args) throws Exception {
    List<String> cmd = new ArrayList<>(Arrays.asList("ffmpeg", "-v", "error", "-y"));
    cmd.addAll(Arrays.asList(args));
    check(new ProcessBuilder(cmd).inheritIO().start().waitFor() == 0, "ffmpeg " + String.join(" ", args));
  }

  static byte[] recompress(byte[] wav, String ext, String... codec) throws Exception {
    Path work = Files.createTempDirectory(dir, "codec");
    Path in = work.resolve("in.wav"), mid = work.resolve("mid." + ext), out = work.resolve("out.wav");
    Files.write(in, wav);
    List<String> args = new ArrayList<>(Arrays.asList("-i", in.toString()));
    args.addAll(Arrays.asList(codec));
    args.add(mid.toString());
    ffmpeg(args.toArray(new String[0]));
    ffmpeg("-i", mid.toString(), "-c:a", "pcm_s16le", out.toString());
    return Files.readAllBytes(out);
  }

  interface Attempt { void run() throws Exception; }
  static void rejects(Class<?> type, String what, Attempt attempt) throws Exception {
    try { attempt.run(); } catch (Exception e) { check(type.isInstance(e), what + " gave " + e); return; }
    throw new AssertionError(what + " was accepted");
  }

  public static void main(String[] a) throws Exception {
    dir = Paths.get(a[0]);
    byte[] aliceSeed = random(32), bobSeed = random(32), eveSeed = random(32);
    FrostAudio.Address alice = FrostAudio.own(aliceSeed, identityKey()), bob = FrostAudio.own(bobSeed, identityKey());
    FrostAudio.Address eve = FrostAudio.own(eveSeed, identityKey());
    org.smssecure.smssecure.crypto.FrostOpus carrier=new org.smssecure.smssecure.crypto.FrostOpus(
        Files.readAllBytes(Paths.get("assets/frostopus/carrier.opus")),Files.readAllBytes(Paths.get("assets/frostopus/carrier.wav")));
    FrostAudio.Address directBob=FrostAudio.Address.parse(carrier.unwrap(carrier.wrap(bob.encode())));
    FrostAudio.Address directAlice=FrostAudio.Address.parse(carrier.unwrap(carrier.wrap(alice.encode())));
    byte[] directBody="FROZEN-DIRECT-1\na@example.org\nb@example.org\nhello".getBytes("UTF-8");
    byte[] sealedDirect=FrostAudio.seal(aliceSeed,alice,directBob,3,1234,directBody);
    FrostAudio.Message directReceived=FrostAudio.open(bobSeed,bob,Collections.singletonList(directAlice),sealedDirect);
    check(directReceived.sender==directAlice && directReceived.kind==3 && Arrays.equals(directReceived.body,directBody),"signed direct chat");
    check(FrostAudio.open(bobSeed,bob,Collections.singletonList(eve),sealedDirect).sender==null,"unknown peer not verified");
    rejects(FrostAudio.NotForYouException.class,"wrong direct recipient",()->FrostAudio.open(eveSeed,eve,Collections.singletonList(directAlice),sealedDirect));
    byte[] brokenAddress=alice.encode(); brokenAddress[brokenAddress.length-1]^=1;
    rejects(IllegalArgumentException.class,"changed public key signature",()->FrostAudio.Address.parse(carrier.unwrap(carrier.wrap(brokenAddress))));

    List<FrostAudio.Address> none = Collections.emptyList();

    // An address survives being sent as recompressed audio, and shows the same FR code.
    byte[] addressAudio = recompress(FrostAudioModem.toWav(FrostAudio.TYPE_ADDRESS, bob.encode()), "m4a", "-c:a", "aac", "-b:a", "64k");
    FrostAudioModem.Frame frame = FrostAudioModem.fromWav(addressAudio);
    check(frame.type == FrostAudio.TYPE_ADDRESS, "type");
    FrostAudio.Address received = FrostAudio.Address.parse(frame.payload);
    check(received.fotrId().equals(bob.fotrId()) && Arrays.equals(received.hash(), bob.hash()), "address");
    for (int i : new int[] {0, 40, 1220, 1300, FrostAudio.ADDRESS_LENGTH - 1}) {
      byte[] bad = bob.encode(); bad[i] ^= 1;
      rejects(IllegalArgumentException.class, "changed address byte " + i, () -> FrostAudio.Address.parse(bad));
    }

    // Real recordings of each sound layout. App version 227 made the first. People keep old audio,
    // so these must always open. To change the sound, add a layout and a recording of it here.
    byte[] saved = new byte[1200];
    new Random(227).nextBytes(saved);
    for (String name : new String[] {"layout-1", "layout-2"}) {
      Path old = dir.resolve(name + ".wav");
      ffmpeg("-i", "tools/frostaudio/" + name + ".m4a", "-c:a", "pcm_s16le", old.toString());
      check(Arrays.equals(saved, FrostAudioModem.fromWav(Files.readAllBytes(old)).payload), name);
    }

    byte[] text = "meet at 8 \u2744 only you can hear this".getBytes("UTF-8");
    byte[] packet = FrostAudio.seal(aliceSeed, alice, received, FrostAudio.KIND_TEXT, 1234567890123L, text);
    check(!Arrays.equals(packet, FrostAudio.seal(aliceSeed, alice, received, FrostAudio.KIND_TEXT, 1234567890123L, text)), "fresh keys");
    FrostAudio.Message m = FrostAudio.open(bobSeed, bob, Arrays.asList(eve, alice), packet);
    check(m.kind == FrostAudio.KIND_TEXT && m.time == 1234567890123L && Arrays.equals(m.body, text) && m.sender == alice, "message");
    check(FrostAudio.open(bobSeed, bob, none, packet).sender == null, "unknown sender must stay unverified");
    rejects(FrostAudio.NotForYouException.class, "wrong key", () -> FrostAudio.open(eveSeed, eve, none, packet));
    rejects(FrostAudio.NotForYouException.class, "sender's own key", () -> FrostAudio.open(aliceSeed, alice, none, packet));
    for (int i : new int[] {0, 31, 32, 1119, 1120, 1130, packet.length - 1}) {
      byte[] bad = packet.clone(); bad[i] ^= 1;
      rejects(FrostAudio.NotForYouException.class, "changed message byte " + i, () -> FrostAudio.open(bobSeed, bob, none, bad));
    }
    byte[] forged = FrostAudio.seal(eveSeed, alice, received, FrostAudio.KIND_TEXT, 1, text);
    rejects(java.security.GeneralSecurityException.class, "forged sender", () -> FrostAudio.open(bobSeed, bob, Arrays.asList(alice), forged));
    System.out.println("Keys: right key opens; wrong key, sender key, 12 changed bytes and a forged sender are refused");

    byte[] voice = FrostAudio.seal(aliceSeed, alice, received, FrostAudio.KIND_VOICE, 1, random(10000));
    String[][] codecs = {
        {"m4a", "-c:a", "aac", "-b:a", "128k"}, {"m4a", "-c:a", "aac", "-b:a", "64k"},
        {"m4a", "-c:a", "aac", "-b:a", "48k"},  {"m4a", "-c:a", "aac", "-b:a", "32k"},
        {"m4a", "-c:a", "aac", "-b:a", "64k", "-ar", "44100", "-ac", "2"}, {"m4a", "-c:a", "aac", "-b:a", "32k", "-ar", "16000"},
        {"m4a", "-c:a", "aac", "-b:a", "32k", "-cutoff", "5000"}, {"m4a", "-c:a", "aac", "-b:a", "32k", "-cutoff", "4000"},
        {"m4a", "-c:a", "aac", "-b:a", "32k", "-aac_coder", "twoloop"}, {"m4a", "-c:a", "aac", "-b:a", "32k", "-aac_coder", "fast"},
        {"m4a", "-c:a", "aac", "-b:a", "48k", "-aac_pns", "0"},
        {"mp3", "-c:a", "libmp3lame", "-b:a", "64k"}, {"mp3", "-c:a", "libmp3lame", "-b:a", "48k", "-ar", "44100"},
        {"ogg", "-c:a", "libopus", "-b:a", "64k"}, {"ogg", "-c:a", "libopus", "-b:a", "32k"},
        {"ogg", "-c:a", "libopus", "-b:a", "24k"}, {"ogg", "-c:a", "libopus", "-b:a", "16k", "-application", "voip"}};
    int[] required = {1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0};
    ExecutorService pool = Executors.newFixedThreadPool(Math.min(4, Runtime.getRuntime().availableProcessors()));
    List<Future<String>> results = new ArrayList<>();
    for (int c = 0; c < codecs.length; c++) {
      String[] codec = codecs[c];
      boolean must = required[c] == 1;
      for (byte[] p : new byte[][] {packet, voice}) {
        results.add(pool.submit(() -> {
          String name = String.join(" ", codec), result = "opened";
          try {
            byte[] wav = recompress(FrostAudioModem.toWav(FrostAudio.TYPE_MESSAGE, p), codec[0], Arrays.copyOfRange(codec, 1, codec.length));
            check(FrostAudio.open(bobSeed, bob, Arrays.asList(alice), FrostAudioModem.fromWav(wav).payload).sender == alice, "sender");
          } catch (FrostAudioModem.UnreadableException e) {
            result = "unreadable: " + e.getMessage();
            check(!must, name + " " + result);
          }
          return String.format("%-60s %5.0f s  %s", name, FrostAudioModem.seconds(p.length), result);
        }));
      }
    }
    pool.shutdown();
    for (Future<String> result : results) System.out.println(result.get());

    byte[] wav = FrostAudioModem.toWav(FrostAudio.TYPE_MESSAGE, packet);
    check(Arrays.equals(FrostAudioModem.fromWav(wav).payload, packet), "untouched wav");
    // Over a third of the sound is lost here. That is past what Reed-Solomon can repair
    // blindly, so this only opens because the reader knows which bytes it heard badly.
    byte[] gaps = wav.clone();
    int symbol = 2 * 4352, data = 44 + 2 * (4800 + 5760 + 960 + 5 * 2304) + symbol;
    for (int at = data + 4 * symbol; at + 8 * symbol < gaps.length; at += 24 * symbol) Arrays.fill(gaps, at, at + 8 * symbol, (byte) 0);
    check(Arrays.equals(FrostAudioModem.fromWav(gaps).payload, packet), "gaps");
    rejects(FrostAudioModem.UnreadableException.class, "cut short", () -> FrostAudioModem.fromWav(Arrays.copyOf(wav, wav.length / 2)));
    rejects(FrostAudioModem.UnreadableException.class, "silence", () -> FrostAudioModem.demodulate(new short[200000], 1, 48000));
    short[] noise = new short[400000];
    for (int i = 0; i < noise.length; i++) noise[i] = (short) (RANDOM.nextGaussian() * 3000);
    rejects(FrostAudioModem.UnreadableException.class, "noise", () -> FrostAudioModem.demodulate(noise, 1, 48000));
    for (int n : new int[] {1, 122, 123, 124, FrostAudioModem.MAX_PAYLOAD}) {
      byte[] p = random(n);
      check(Arrays.equals(p, FrostAudioModem.fromWav(FrostAudioModem.toWav(3, p)).payload), "length " + n);
    }
    System.out.println("Passed");
  }
}
