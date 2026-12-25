"""Local Frost-Qore companion, no wallet secrets and no public listening port."""
import argparse, hashlib, math, re, socket, sqlite3, struct, time
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric import mldsa

TAG=b'FROZEN-FOTR-ME-1'
CONTEXT=b'FROZEN_ME_BIND_V1'
NAME=r'(?!xn--)[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?\.frost\.me'
def require(ok):
    if not ok:
        raise ValueError('Invalid identity, owner, network, expiry or revision')

def waveform(fields):
    tone=[math.floor(16000*math.sin(i*math.pi/24)+.5) for i in range(48)]
    cycles=[struct.pack('<48h',*(sign*x for x in tone)) for sign in (1,-1)]
    pcm=b''.join(cycles[(v>>i)&1] for v in hashlib.sha256(fields).digest() for i in reversed(range(8)))
    return struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(pcm),b'WAVE',b'fmt ',16,1,1,48000,96000,2,16,b'data',len(pcm))+pcm

def parse(card):
    require(card.startswith(TAG) and 31000<len(card)<33000)
    pos=len(TAG)+1
    end=pos+card[pos-1]
    name=card[pos:end].decode('ascii')
    require(re.fullmatch(NAME,name) and card[end]==5)
    fields=card[:end+33+2592]
    require(card[len(fields):-4627]==waveform(fields))
    mldsa.MLDSA87PublicKey.from_public_bytes(fields[-2592:]).verify(card[-4627:],card[:-4627])
    return name

def rpc(port,command):
    data=command.encode('ascii')
    with socket.create_connection(('127.0.0.1',port),timeout=3) as sock:
        sock.sendall(struct.pack('>4sI',b'QDEV',len(data))+data)
        with sock.makefile('rb') as f:
            tag,size=struct.unpack('>4sI',f.read(8))
            require(tag==b'QDEV' and 0<size<=1024)
            raw=f.read(size)
            require(len(raw)==size and not raw.startswith(b'ERR '))
            return raw.decode('ascii')

def binding(net,card,revision,expires):
    require(len(net)==32 and 0<revision<2**63 and 0<expires<2**63)
    return CONTEXT+net+struct.pack('>QQ',revision,expires)+hashlib.sha256(card).digest()

class Registry:
    def __init__(self,db,port,net):
        self.db,self.port,self.net=db,port,net
        db.execute('CREATE TABLE IF NOT EXISTS cards(net BLOB,name TEXT,revision INTEGER,expires INTEGER,card BLOB,pk BLOB,sig BLOB, PRIMARY KEY(net,name))')

    def verify(self,name,revision,expires,card,pk,sig):
        require(parse(card)==name and len(pk)==1952 and int(time.time())<expires)
        mldsa.MLDSA65PublicKey.from_public_bytes(pk).verify(sig,binding(self.net,card,revision,expires),context=CONTEXT)
        status=rpc(self.port,'status').split()
        require(len(status)==7 and status[1]==self.net.hex())
        owner=hashlib.sha3_256(b'QOIN_LOCK_V2'+bytes.fromhex('0101')+pk).hexdigest()
        require(rpc(self.port,'resolve '+name[:-9]+'.qoin.me')==owner)

    def put(self,revision,expires,card,pk,sig):
        name=parse(card)
        self.verify(name,revision,expires,card,pk,sig)
        with self.db:
            cur=self.db.execute('''INSERT INTO cards VALUES (?,?,?,?,?,?,?)
             ON CONFLICT(net,name) DO UPDATE SET revision=excluded.revision,expires=excluded.expires,
             card=excluded.card,pk=excluded.pk,sig=excluded.sig WHERE excluded.revision>cards.revision''',
             (self.net,name,revision,expires,card,pk,sig))
            require(cur.rowcount==1)

    def get(self,name):
        row=self.db.execute('SELECT revision,expires,card,pk,sig FROM cards WHERE net=? AND name=?',(self.net,name)).fetchone()
        require(row is not None)
        self.verify(name,*row)
        return row[2]

if __name__=='__main__':
    a=argparse.ArgumentParser()
    a.add_argument('--net',required=True,type=bytes.fromhex)
    a.add_argument('--port',required=True,type=int)
    a.add_argument('--db',default='frozen.sqlite')
    sub=a.add_subparsers(dest='action',required=True)
    get=sub.add_parser('get')
    get.add_argument('name')
    get.add_argument('output',type=Path)
    for cmd in ['prepare','register']:
        p=sub.add_parser(cmd)
        p.add_argument('card',type=Path)
        p.add_argument('revision',type=int)
        p.add_argument('expires',type=int)
        if cmd=='register':
            p.add_argument('owner_public',type=Path)
            p.add_argument('signature',type=Path)
        else:
            p.add_argument('output',type=Path)
    args=a.parse_args()
    reg=Registry(sqlite3.connect(args.db),args.port,args.net)
    if args.action=='get':
        data=reg.get(args.name)
    else:
        require(args.card.stat().st_size<33000)
        card=args.card.read_bytes()
        print(parse(card),hashlib.sha256(card).hexdigest())
        if args.action=='prepare':
            data=binding(args.net,card,args.revision,args.expires)
        else:
            require(args.owner_public.stat().st_size==1952 and args.signature.stat().st_size==3309)
            reg.put(args.revision,args.expires,card,args.owner_public.read_bytes(),args.signature.read_bytes())
            print('Registered locally')
            raise SystemExit
    with args.output.open('xb') as out:
        out.write(data)
