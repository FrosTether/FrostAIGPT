#!/usr/bin/env bash
# Runs the app's real session code on a computer: run.sh <empty work folder>
set -euo pipefail
cd "$(dirname "$0")/../.."
DIR="$1"; C=src/org/smssecure/smssecure; M=https://repo.maven.apache.org/maven2
mkdir -p "$DIR/lib" "$DIR/out" "$DIR/stub/android/util"
get() { curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o "$DIR/lib/$2.jar" "$M/$1/$2.jar"; }
get org/bouncycastle/bcprov-jdk15to18/1.80 bcprov-jdk15to18-1.80
get org/whispersystems/signal-protocol-java/2.8.1 signal-protocol-java-2.8.1
get org/whispersystems/curve25519-java/0.5.0 curve25519-java-0.5.0
get com/google/protobuf/protobuf-javalite/3.10.0 protobuf-javalite-3.10.0
cat > "$DIR/stub/android/util/Log.java" <<'JAVA'
package android.util;
public class Log {
  public static int w(String t, String m) { return 0; }
  public static int w(String t, Throwable e) { return 0; }
  public static int w(String t, String m, Throwable e) { return 0; }
}
JAVA
javac -nowarn -cp "$DIR/lib/*" -d "$DIR/out" "$DIR/stub/android/util/Log.java" \
  $C/crypto/{SessionBuilder,SessionLife,DestroyWave,FrostedPq,FrostedPqIdentity,FrostedMaster,FrostedRatchetingSession,PqRelay,PqPendingStore}.java \
  $C/protocol/KeyExchangeMessage.java tools/pqtest/*.java
java -cp "$DIR/lib/*:$DIR/out" t.PqTest
