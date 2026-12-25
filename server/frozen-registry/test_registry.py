from registry import *
import unittest, threading, socketserver
from cryptography.exceptions import InvalidSignature
net=bytes(range(32))
name=b'test-42.frost.me'
class MockNode(socketserver.StreamRequestHandler):
    def handle(self):
        tag,n=struct.unpack('>4sI',self.rfile.read(8))
        assert tag==b'QDEV'
        data=self.server.answers[self.rfile.read(n)]
        self.wfile.write(struct.pack('>4sI',tag,len(data))+data)

class TestRegistry(unittest.TestCase):
    def test_registration(self):
        wallet=mldsa.MLDSA65PrivateKey.generate()
        pk=wallet.public_key().public_bytes_raw()
        owner=hashlib.sha3_256(b'QOIN_LOCK_V2'+b'\x01\x01'+pk).hexdigest().encode()
        chat=mldsa.MLDSA87PrivateKey.generate()
        fields=TAG+bytes([len(name)])+name+b'\x05'+bytes(range(32))+chat.public_key().public_bytes_raw()
        body=fields+waveform(fields)
        card=body+chat.sign(body)
        self.assertEqual(parse(card),name.decode())
        with self.assertRaises(InvalidSignature): parse(card[:-1]+bytes([card[-1]^1]))
        with self.assertRaises(ValueError): parse(card[:3000]+b'\0'*100+card[3100:])
        with socketserver.TCPServer(('127.0.0.1',0),MockNode) as node:
            node.answers={b'status':b'QDEV '+net.hex().encode()+b' 1 x 0 1 0', b'resolve test-42.qoin.me':owner}
            threading.Thread(target=node.serve_forever,daemon=True).start()
            self.addCleanup(node.shutdown)
            r=Registry(sqlite3.connect(':memory:'),node.server_address[1],net)
            def put(i):
                exp=int(time.time())+3600
                r.put(i,exp,card,pk,wallet.sign(binding(net,card,i,exp),context=CONTEXT))
            put(1)
            self.assertEqual(r.get(name.decode()),card)
            with self.assertRaises(ValueError): put(1)
            put(2)
            with self.assertRaises(ValueError): put(1)
            r.net=bytes(32)
            with self.assertRaises(InvalidSignature): put(3)
            r.net=net
            node.answers[b'resolve test-42.qoin.me']=b'00'*32
            with self.assertRaises(ValueError): r.get(name.decode())
            with self.assertRaises(ValueError): put(3)
            node.shutdown()
if __name__=='__main__': unittest.main()
