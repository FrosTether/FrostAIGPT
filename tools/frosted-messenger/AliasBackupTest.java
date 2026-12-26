import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.Arrays;
import org.smssecure.smssecure.crypto.FotrAliasPolicy;
import org.smssecure.smssecure.crypto.FotrSoundKey;

public class AliasBackupTest {
  public static void main(String[] args) throws Exception {
    for(String label : new String[]{"jake","frost-core","a","0","abc123"}) if(!FotrAliasPolicy.validLabel(label)) throw new AssertionError(label);
    for(String label : new String[]{"","-a","a-","xn--abc","a.qoin.me","A","a\n","é","abcdefghijklmnopqrstuvwxyz0123456"}) if(FotrAliasPolicy.validLabel(label)) throw new AssertionError(label);
    if(FotrAliasPolicy.newPassphrase("12345678901234".toCharArray())) throw new AssertionError("14-character password");
    if(!FotrAliasPolicy.newPassphrase("123456789012345".toCharArray())) throw new AssertionError("15-character password");
    if(FotrAliasPolicy.newPassphrase("😀😀😀😀😀😀😀😀😀😀😀😀😀😀".toCharArray())) throw new AssertionError("Count code points");
    byte[] payload="{\"v\":2,\"app\":\"Frosted\",\"sms\":{\"identity\":\"fixture-only\",\"mldsa87\":\"fixture-only\"},\"qoinAlias\":\"frost-core\",\"frostchain\":{\"v\":1,\"address\":\"frEE3uCKGU9iAphphAxem3Vu3RnZD2MqZLSvw6HBtExuR1mc3Z4Fw5GAGmnXDF5yY8EfcNhxnh1EB9UvsjzZ8xWj1jmqCHX6p\"}}".getBytes(StandardCharsets.UTF_8);
    char[] pass="disposable-fixture-password".toCharArray();
    byte[] wav=FotrSoundKey.seal(payload,pass);
    if(!Arrays.equals(payload,FotrSoundKey.open(wav,pass))) throw new AssertionError("Native restore");
    try { FotrSoundKey.open(wav,"another-password".toCharArray()); throw new AssertionError("Wrong password accepted"); }
    catch(FotrSoundKey.WrongPassphraseException expected) {}
    byte[] truncated=Arrays.copyOf(wav,wav.length-768);
    try { FotrSoundKey.open(truncated,pass); throw new AssertionError("Truncated file accepted"); }
    catch(FotrSoundKey.WrongPassphraseException expected) {}
    Files.write(Paths.get(args[0]),wav);
    System.out.println("Native alias policy, encrypted WAV recovery, wrong password and truncation checks passed.");
  }
}
