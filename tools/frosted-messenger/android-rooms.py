#!/usr/bin/env python3
"""Make a PIN room on the emulator and chat with a guest on this computer, over a real Qore relay node.
Runs right after android-alias-ui.py, whose helpers it uses. Usage: android-rooms.py QORE_RELAY CLASSPATH"""
import re, subprocess, sys, tempfile, time
from android_screen import P, adb, click, dismiss_known, is_text, nodes, shot, wait_for
relay,classpath=sys.argv[1:3]
work=tempfile.mkdtemp()
node=subprocess.Popen([relay,work+'/node','127.0.0.1:47301'],stdout=subprocess.DEVNULL)
try:
    def type_into(place,value):
        """Fields go by their order on the screen: a web page's labels aren't always in the dump."""
        wait_for(lambda n:len(edits())>place,'No field to type '+value+' in')
        click(edits()[place])
        adb('shell','input','text',value)
        time.sleep(1)
    def edits():return [n for n in nodes() if n.get('class')=='android.widget.EditText' and n.get('package')==P]
    def named(s):return lambda n:s in (n.get('text'),n.get('content-desc')) and n.get('package')==P
    def says(s):return lambda n:s in n.get('text','')+n.get('content-desc','') and n.get('package')==P
    click(wait_for(is_text('Chat'),'Chat tab',handle=dismiss_known))
    click(wait_for(is_text('Open rooms'),'Rooms missing from Chat'))
    click(wait_for(says('New room'),'Rooms screen did not open',seconds=60))
    shot('rooms-empty')
    type_into(0,'Emulator')
    click(wait_for(named('Next'),'Next'))
    type_into(0,'Snowroom')
    type_into(1,'4821')
    type_into(2,'4821')
    click(wait_for(named('Make room'),'Make room'))
    code=re.search(r'[2-9A-Z]{4}(-[2-9A-Z]{4}){5}-[2-9A-Z]{2}',wait_for(lambda n:re.search(r'[2-9A-Z]{4}(-[2-9A-Z]{4}){5}-[2-9A-Z]{2}',n.get('text','')),'No room code',seconds=60).get('text')).group(0)
    shot('room-details')
    guest=subprocess.Popen(['java','-cp',classpath,'RelayTest','127.0.0.1:47301','guest',code,'4821','over-qore'],stdout=subprocess.PIPE,text=True)
    click(wait_for(named('Close'),'Close'))
    wait_for(says('over-qore'),'The guest did not get in or was not heard',seconds=120)
    type_into(0,'heard-you')
    click(wait_for(named('Send'),'Send'))
    out,_=guest.communicate(timeout=120)
    if guest.returncode or 'answer: heard-you' not in out:raise RuntimeError('The guest got no answer: '+out)
    wait_for(says('heard-you'),'My own message is missing')
    shot('room')
    # What was said is still there after the app restarts.
    adb('shell','am','force-stop',P)
    adb('shell','monkey','-p',P,'-c','android.intent.category.LAUNCHER','1')
    click(wait_for(is_text('Chat'),'Chat tab after restart',handle=dismiss_known))
    click(wait_for(is_text('Open rooms'),'Rooms missing after restart'))
    click(wait_for(lambda n:'Snowroom' in n.get('text','')+n.get('content-desc','') and n.get('clickable')=='true','The room is gone after a restart',seconds=60))
    wait_for(says('over-qore'),'Messages are gone after a restart')
    # Back goes to the rooms list, then to Chat.
    adb('shell','input','keyevent','4')
    wait_for(says('New room'),'Back did not return to the rooms list')
    shot('rooms')
    adb('shell','input','keyevent','4')
    wait_for(is_text('Open rooms'),'Back did not return to Chat')
    print('A PIN room on the emulator worked over a real Qore node, both ways and after a restart.')
finally:
    node.terminate()
