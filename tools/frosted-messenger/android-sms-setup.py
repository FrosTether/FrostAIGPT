#!/usr/bin/env python3
"""Turn on carrier texts by tapping like a person would, on a disposable Android 15 emulator.

Installs the app the way an app store does it, and the way a browser does it, which makes Android
block SMS until restricted settings are allowed. Then a second emulator joins, and the two phones
must start encrypting their texts without anyone tapping Encrypt.
"""
import atexit, base64, os, re, subprocess, sys, threading, time, xml.etree.ElementTree as ET
P='tech.finux.frosted.sms'
APK=sys.argv[1]
STORE,BROWSER='0','4'  # PackageInstaller.PACKAGE_SOURCE_UNSPECIFIED and _DOWNLOADED_FILE
NUMBER='5552347890'
os.environ['ANDROID_SERIAL']='emulator-5554'
def adb(*args):
    return subprocess.run(['adb',*args],text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,check=True).stdout
def nodes():
    ns=[]
    for _ in range(3):
        try:
            adb('shell','uiautomator','dump','/sdcard/frozen-sms.xml')
            ns=list(ET.fromstring(adb('shell','cat','/sdcard/frozen-sms.xml')).iter('node'))
        except (subprocess.CalledProcessError,ET.ParseError):
            return []
        # A slow emulator's home screen can freeze and cover any screen. That says nothing about this app; its own freeze must still fail.
        wait=next((n for n in ns if n.get('resource-id')=='android:id/aerr_wait'),None)
        if wait is None or not any('launcher isn' in text(n) for n in ns):break
        click(wait)
    return ns
def text(n):return n.get('text','').casefold()
def says(s,pkg=None):return lambda n:s.casefold() in text(n) and pkg in (None,n.get('package'))
def is_text(*options):return lambda n:text(n) in [s.casefold() for s in options]
def click(n):
    b=list(map(int,re.findall(r'\d+',n.get('bounds',''))))
    adb('shell','input','tap',str((b[0]+b[2])//2),str((b[1]+b[3])//2))
    time.sleep(1.5)
def screen(title):
    print('--',title)
    for n in nodes():
        if n.get('text') or n.get('content-desc'):
            print('  ',n.get('package'),n.get('resource-id'),repr(n.get('text')),repr(n.get('content-desc')),n.get('enabled'))
    sys.stdout.flush()
def first_launch_prompt(ns):
    """Android's own questions for a newly opened app: built for an older version, and notifications."""
    asks_notifications=any('send you notifications' in text(n) for n in ns)
    for n in ns:
        rid=n.get('resource-id','')
        if (text(n)=='ok' and n.get('package')=='android') or (asks_notifications and rid.endswith(':id/permission_allow_button')):
            click(n);return
def find(predicate):return next((n for n in nodes() if predicate(n)),None)
def scroll(ns,down):
    """Our setup screen can be taller than this small emulator."""
    if not any(text(n)=='continue to chat without sms' or text(n).startswith('encrypted texts') or text(n)=='open app settings' for n in ns):return
    n=next((n for n in ns if n.get('package')==P and n.get('scrollable')=='true'),None)
    if n is None:return
    l,t,r,b=map(int,re.findall(r'\d+',n.get('bounds','')))
    x,high,low=(l+r)//2,t+(b-t)//5,b-(b-t)//5
    adb('shell','input','swipe',str(x),str(low if down else high),str(x),str(high if down else low),'400')
def wait_for(predicate,desc,seconds=45):
    end=time.monotonic()+seconds
    tries=0
    while time.monotonic()<end:
        ns=nodes()
        n=next((x for x in ns if predicate(x)),None)
        if n is not None:return n
        first_launch_prompt(ns)
        tries+=1
        if tries%4==0:scroll(ns,tries//12%2==0)
        time.sleep(.5)
    screen('failed: '+desc)
    print(adb('logcat','-d','-s','FrozenSms','SmsListener','SmsReceiveJob','AndroidRuntime:E')[-6000:])
    print('SMS role:',adb('shell','cmd','role','get-role-holders','android.app.role.SMS').strip())
    print('\n'.join(l for l in adb('logcat','-b','radio','-d').splitlines() if 'SMS' in l.upper())[-5000:])
    raise RuntimeError(desc)
def phone_on():
    return adb('shell','cmd','role','get-role-holders','android.app.role.SMS').strip()==P
def ask_for_role():
    """Tap the app's button, then choose the app in Android's own dialog. False if Android refused."""
    click(wait_for(is_text('Choose Frozen Messenger as default SMS app'),'Default SMS button missing'))
    time.sleep(2)
    screen('after asking to be the default SMS app')
    choice=find(lambda n:text(n)=='frozen messenger' and n.get('package')!=P)
    if choice is None:return False
    click(choice)
    button=find(is_text('Set as default','Yes','OK'))
    if button is not None and button.get('enabled')=='true':click(button)
    time.sleep(3)
    screen('after choosing Frozen Messenger')
    return phone_on()
def start(source):
    subprocess.run(['adb','uninstall',P],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    adb('push',APK,'/data/local/tmp/frozen.apk')
    print(adb('shell','pm','install','--package-source',source,'/data/local/tmp/frozen.apk').strip())
    adb('shell','monkey','-p',P,'-c','android.intent.category.LAUNCHER','1')
    click(wait_for(is_text('continue'),'Welcome screen'))
    click(wait_for(is_text('phone'),'Phone tab'))
def conversation():
    """A text arrives, opens, says it isn't encrypted, and offers to encrypt."""
    wait_for(lambda n:n.get('content-desc','').casefold()=='more options' and n.get('package')==P,'Conversations did not open')
    if not phone_on():raise RuntimeError('SMS role lost before incoming test')
    print('Incoming SMS injection:',adb('emu','sms','send',NUMBER,'hello from a normal phone').strip())
    click(wait_for(says('hello from a normal phone',P),'Incoming text did not appear'))
    wait_for(is_text('Not encrypted'),'Encryption banner missing')
    box=wait_for(lambda n:n.get('resource-id','').endswith(':id/embedded_text_editor'),'Text box missing')
    click(box);adb('shell','input','text','plainreply')
    click(wait_for(lambda n:n.get('resource-id','').endswith(':id/send_button'),'Send button missing'))
    wait_for(lambda n:text(n)=='plainreply' and not n.get('resource-id','').endswith('embedded_text_editor'),'Sent text did not appear')
    end=time.monotonic()+30
    while 'plainreply' not in adb('shell','content','query','--uri','content://sms/sent','--projection','body') and time.monotonic()<end:time.sleep(1)
    print('Sent texts in Android:',adb('shell','content','query','--uri','content://sms/sent','--projection','body').strip())
    adb('shell','input','keyevent','4')
    click(wait_for(is_text('Encrypt'),'Encrypt button missing'))
    wait_for(says('Encrypt texts with'),'Encrypt question missing')
    wait_for(is_text('Send request'),'Send request button missing')
    click(wait_for(is_text('Cancel'),'Cancel button missing'))
    wait_for(is_text('Not encrypted'),'Encryption banner did not stay')
def check_crash():
    crash=adb('logcat','-d','-s','AndroidRuntime:E')
    print(adb('logcat','-d','-s','FrozenSms').strip())
    if 'Process: '+P in crash:raise RuntimeError('App crashed:\n'+crash[-4000:])

adb('logcat','-c')
print('=== Installed like an app store does it')
start(STORE)
if find(says('Allow restricted settings')) is not None:raise RuntimeError('Blocked-SMS help shown for a store install')
if not ask_for_role():raise RuntimeError('Android refused the SMS role for a store install')
conversation()
check_crash()
print('Store install: SMS turned on by tapping; receive, send and the Encrypt button work.')

print('=== Installed like a browser does it')
start(BROWSER)
wait_for(says('installed from a browser or a file'),'App did not explain the block')
if ask_for_role():
    print('Android did not block this install.')
else:
    dismiss=find(is_text('OK','Close','Cancel','Got it'))
    if dismiss is not None:click(dismiss)
    click(wait_for(is_text('Open app settings'),'App settings button missing or off screen'))
    screen('Android app settings')
    click(wait_for(lambda n:n.get('content-desc','').casefold()=='more options','No menu in app settings'))
    click(wait_for(is_text('Allow restricted settings'),'Allow restricted settings missing'))
    screen('after Allow restricted settings')
    adb('shell','input','keyevent','4');time.sleep(1.5)
    if not ask_for_role():raise RuntimeError('SMS still blocked after following the steps in the app')
conversation()
check_crash()
print('Browser install: the steps shown in the app turned SMS on.')

print('=== SMS app chosen, but a permission turned off in Android settings')
adb('shell','pm','revoke',P,'android.permission.READ_CONTACTS')
adb('shell','pm','revoke',P,'android.permission.WRITE_CONTACTS')
adb('shell','monkey','-p',P,'-c','android.intent.category.LAUNCHER','1')
click(wait_for(is_text('phone'),'Phone tab'))
wait_for(lambda n:text(n).endswith('android still has to allow: contacts.'),'Setup screen does not name the missing permission')
wait_for(is_text('Grant Phone permissions'),'Grant button missing')
wait_for(is_text('Open app settings'),'App settings button missing or off screen')
check_crash()
print('Missing permission: the setup screen names it.')

print('=== Two phones text each other')
def use(port):os.environ['ANDROID_SERIAL']='emulator-'+port
def second_phone():
    home=os.environ['ANDROID_HOME']
    tools=os.path.join(home,'cmdline-tools','latest','bin','avdmanager')
    subprocess.run([tools,'create','avd','--force','-n','second','-k','system-images;android-35;google_apis;x86_64','-d','pixel'],input='no\n',text=True,check=True)
    subprocess.Popen([os.path.join(home,'emulator','emulator'),'-avd','second','-port','5556','-no-window','-gpu','swiftshader_indirect','-no-snapshot','-noaudio','-no-boot-anim'],
                     stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    use('5556')
    adb('wait-for-device')
    end=time.monotonic()+420
    while time.monotonic()<end:
        if subprocess.run(['adb','shell','getprop','sys.boot_completed'],text=True,capture_output=True).stdout.strip()=='1':break
        time.sleep(3)
    else:raise RuntimeError('Second phone did not start')
    for scale in ('window_animation_scale','transition_animation_scale','animator_duration_scale'):adb('shell','settings','put','global',scale,'0')
    time.sleep(10)
# Emulators no longer deliver texts to each other, so this carries them. The debug app logs what it hands to
# the carrier for these made-up numbers, and that goes to the other phone's modem as an incoming SMS.
# The sender is written +1555521xxxx, as carriers do, while the chats are opened without the plus.
WIRE=[]
def carry(port,other):
    log=subprocess.Popen(['adb','-s','emulator-'+port,'logcat','-T','1','-v','raw','-s','FrozenWire:I'],text=True,stdout=subprocess.PIPE)
    for line in log.stdout:
        found=re.match(r'(\+?1555521\d{4}) ([A-Za-z0-9+/=]+)$',line.strip())
        if not found:continue
        body=base64.b64decode(found.group(2)).decode()
        WIRE.append((port,body))
        # The console takes "sms pdu" and says OK, but the modem drops it. "sms send" arrives, long texts included.
        answer=subprocess.run(['adb','-s','emulator-'+other,'emu','sms','send','+1555521'+port,body],text=True,capture_output=True).stdout.strip()
        if not answer.endswith('OK'):print('Text not carried to '+other+':',answer,flush=True)
        print('Carried',port,'->',other,len(body),'characters',flush=True)
def sim_state():
    return 'SIM '+adb('shell','getprop','gsm.sim.state').strip()+', network '+adb('shell','getprop','gsm.operator.alpha').strip()
def wait_for_sim():
    end=time.monotonic()+150
    while 'LOADED' not in sim_state():
        if time.monotonic()>end:raise RuntimeError('The emulator itself has no SIM: '+sim_state())
        time.sleep(2)
    print(sim_state())
def explain():
    """Both phones' side of a text that did not arrive."""
    for port in ('5554','5556'):
        use(port)
        screen(port+' · '+sim_state())
        print(adb('logcat','-d','-s','SmsListener','SmsReceiveJob','SmsSendJob','SmsSentJob','SmsDecryptJob','AutoEncrypt','FrostedKeyRelay','SmsDeliveryListener')[-5000:])
        print('\n'.join(l for l in adb('logcat','-b','radio','-d').splitlines() if 'SMS' in l.upper())[-3000:])
def arrives(words,desc):
    try:return wait_for(says(words,P),desc,90)
    except RuntimeError:explain();raise
def turn_on_sms():
    wait_for_sim()
    start(STORE)
    if not ask_for_role():raise RuntimeError('Android refused the SMS role')
    wait_for(lambda n:n.get('content-desc','').casefold()=='more options' and n.get('package')==P,'Conversations did not open',90)
def open_chat(other):
    adb('shell','am','start','-a','android.intent.action.SENDTO','-d','smsto:1555521'+other,'-p',P)
    wait_for(lambda n:n.get('resource-id','').endswith(':id/embedded_text_editor'),'Conversation did not open')
def send(words):
    if not phone_on():raise RuntimeError('SMS role lost before sending on '+os.environ['ANDROID_SERIAL'])
    print('Sending on '+os.environ['ANDROID_SERIAL']+'; '+sim_state())
    click(wait_for(lambda n:n.get('resource-id','').endswith(':id/embedded_text_editor'),'Text box missing'))
    adb('shell','input','text',words)
    click(wait_for(lambda n:n.get('resource-id','').endswith(':id/send_button'),'Send button missing'))
def encrypted(phone):
    end=time.monotonic()+150
    while time.monotonic()<end:
        ns=nodes()
        if any(n.get('resource-id','').endswith(':id/embedded_text_editor') for n in ns) and not any(text(n) in ('not encrypted','not encrypted yet') for n in ns):return
        time.sleep(2)
    screen('still not encrypted on '+phone)
    print(adb('logcat','-d','-s','AutoEncrypt','FrostedKeyRelay','SmsDecryptJob')[-4000:])
    raise RuntimeError('Encryption did not turn on by itself on '+phone)
atexit.register(lambda:subprocess.run(['adb','-s','emulator-5556','emu','kill']))  # left running, it holds the CI job open
# The key server's own code, run here, unless KEY_SERVER=public asks for the live one the released app uses.
public_keys=os.environ.get('KEY_SERVER')=='public'
if not public_keys:
    keys=subprocess.Popen(['node',os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../server/keys-worker/local.mjs')])
    atexit.register(keys.kill)
print('Key server:','public' if public_keys else 'local copy')
second_phone()
if not public_keys:
    for port in ('5554','5556'):
        use(port);adb('shell','setprop','debug.frosted.keys','http://10.0.2.2:8787/v1/')
use('5556')
for a,b in (('5554','5556'),('5556','5554')):threading.Thread(target=carry,args=(a,b),daemon=True).start()
turn_on_sms()
use('5554');turn_on_sms()
open_chat('5556')
wait_for(is_text('Not encrypted'),'New conversation does not say it is not encrypted')
send('firsttext')
use('5556');open_chat('5554')
if not phone_on():raise RuntimeError('Receiving phone lost SMS role')
arrives('firsttext','First text did not arrive')
encrypted('second phone')
use('5554');encrypted('first phone')
send('secrettext')
use('5556');arrives('secrettext','Encrypted text did not arrive or open')
send('secretreply')
use('5554');wait_for(says('secretreply',P),'Encrypted reply did not arrive or open',90)
screen('first phone at the end')
check_crash();use('5556');check_crash()
print('Two phones turned encryption on by themselves and exchanged encrypted texts.')

print('=== New keys, a day-old session, and no way back to plaintext')
both=('5554','5556')
def session():
    """(id, quantum-resistant) for each phone, read from the app's files as root."""
    found=[]
    for port in both:
        xml=subprocess.run(['adb','-s','emulator-'+port,'shell','cat','/data/data/'+P+'/shared_prefs/frosted_sessions.xml'],text=True,capture_output=True).stdout
        id_=re.search(r'name="id_[^"]*">([^<]+)<',xml)
        found.append((id_ and id_.group(1).strip(),'name="quantum_' in xml))
    return found
def agreed(old):
    end=time.monotonic()+120
    while time.monotonic()<end:
        a,b=session()
        if a==b and a[0] and a[0]!=old:
            if not a[1]:raise RuntimeError('The session is not quantum-resistant')
            return a[0]
        time.sleep(2)
    print(session());explain();raise RuntimeError('The phones did not agree on a new session')
for port in both:
    subprocess.run(['adb','-s','emulator-'+port,'root'],check=True);time.sleep(3)
    subprocess.run(['adb','-s','emulator-'+port,'wait-for-device'],check=True)
    for a,b in (('5554','5556'),('5556','5554')):
        if a==port:threading.Thread(target=carry,args=(a,b),daemon=True).start()  # adb root ends the first log
def later(minutes):
    for port in both:
        use(port);adb('shell','settings','put','global','auto_time','0')
        now=int(adb('shell','date','+%s').strip())
        adb('shell','date','@'+str(now+minutes*60))
first=agreed(None)
later(16)
use('5554');send('refreshtext')
use('5556');arrives('refreshtext','Text that starts a refresh did not arrive')
second=agreed(first)
send('afterrefresh')
use('5554');arrives('afterrefresh','Text after the refresh did not arrive')
if find(says('key exchange')) is not None:raise RuntimeError('A refresh left a line in the chat')
print('Keys were refreshed after 15 minutes, both ways still open.')
later(25*60)
before=len(WIRE)
send('dayoldtext')
third=agreed(second)
if any(n.get('resource-id','').endswith(':id/embedded_text_editor') and 'dayoldtext' in text(n) for n in nodes()) is False:raise RuntimeError('The unsent text was lost')
click(wait_for(lambda n:n.get('resource-id','').endswith(':id/send_button'),'Send button missing'))
use('5554');arrives('dayoldtext','Text after a day did not arrive')
print('A day-old session was not used; new keys came first.')
for _ in range(3):  # a text landing at the same moment redraws the menu and closes it
    click(wait_for(lambda n:n.get('content-desc','')=='Security','Security menu missing'))
    if find(says('end secure session')) is not None:break
click(wait_for(says('end secure session'),'End session missing',10))
click(wait_for(is_text('Yes'),'Yes missing'))
use('5556')
wait_for(is_text('Not encrypted'),'The other phone did not notice the session ended',90)
send('mustnotleak')
wait_for(is_text('This chat was encrypted'),'No question before a plaintext text')
click(wait_for(says('t send'),'Button to not send missing'))
time.sleep(5)
for word in ('secrettext','secretreply','refreshtext','afterrefresh','dayoldtext','mustnotleak'):
    if any(word in body for _,body in WIRE):raise RuntimeError(word+' was sent readable')
use('5554');check_crash();use('5556');check_crash()
print('None of the encrypted texts was readable on the wire.')
