#include "fotr_wave.h"
#include <string.h>

static const uint8_t magic[5] = {'F','M','S','G',1};
static const int16_t tone[48] = {0,2088,4141,6123,8000,9740,11314,12694,13856,14782,15455,15863,16000,15863,15455,14782,13856,12694,11314,9740,8000,6123,4141,2088,0,-2088,-4141,-6123,-8000,-9740,-11314,-12694,-13856,-14782,-15455,-15863,-16000,-15863,-15455,-14782,-13856,-12694,-11314,-9740,-8000,-6123,-4141,-2088};
static void put32(uint8_t *p, uint32_t x) {
    for (int i=0;i<4;i++) p[i]=(uint8_t)(x>>(8*i));
}
static void header(uint8_t *p,size_t length) {
    static const uint8_t h[44] = {
      'R','I','F','F',0,0,0,0,'W','A','V','E','f','m','t',' ',
      16,0,0,0,1,0,1,0,128,187,0,0,0,119,1,0,2,0,16,0,'d','a','t','a',0,0,0,0};
    memcpy(p,h,44);
    put32(p+4,(uint32_t)length-8);
    put32(p+40,(uint32_t)length-44);
}
static void emit(uint8_t *p,uint8_t b) {
    for (int bit=7;bit>=0;bit--) {
        for (int i=0;i<48;i++) {
            uint16_t x=(uint16_t)((b&(1<<bit)) ? -tone[i] : tone[i]);
            *p++=(uint8_t)x;
            *p++=(uint8_t)(x>>8);
        }
    }
}
static uint8_t read_byte(const uint8_t *p) {
    unsigned b=0;
    for (int bit=0;bit<8;bit++) {
        int64_t sum=0;
        for (int i=0;i<48;i++,p+=2) {
            int x=p[0]+256*p[1];
            if (x>=32768) x-=65536;
            sum+=(int64_t)x*tone[i];
        }
        b=2*b+(sum<0);
    }
    return (uint8_t)b;
}
size_t fotr_wave_encode(const uint8_t *s,size_t n,uint8_t *out,size_t cap) {
    if (!s || !out || n<16 || n>FOTR_MAX_SEALED || cap<FOTR_WAV_SIZE(n) ||
        !memcmp(s,"FOTR1",5)) return 0;
    header(out,FOTR_WAV_SIZE(n));
    uint8_t *p=out+44;
    for (size_t i=0;i<5;i++,p+=768) emit(p,magic[i]);
    emit(p,(uint8_t)(n>>8));
    emit(p+768,(uint8_t)n);
    p+=1536;
    for (size_t i=0;i<n;i++,p+=768) emit(p,s[i]);
    return FOTR_WAV_SIZE(n);
}
size_t fotr_wave_decode(const uint8_t *w,size_t len,uint8_t *out,size_t cap) {
    if (!w || !out || len<FOTR_WAV_SIZE(16) || len>FOTR_WAV_SIZE(FOTR_MAX_SEALED)
        || (len-44)%768) return 0;
    uint8_t h[44];
    header(h,len);
    if (memcmp(h,w,44)) return 0;
    const uint8_t *p=w+44;
    for (size_t i=0;i<5;i++,p+=768) if (read_byte(p)!=magic[i]) return 0;
    size_t n=256u*read_byte(p)+read_byte(p+768);
    if (n>cap || FOTR_WAV_SIZE(n)!=len) return 0;
    p+=1536;
    for (size_t i=0;i<n;i++,p+=768) out[i]=read_byte(p);
    if (!memcmp(out,"FOTR1",5)) { memset(out,0,n); return 0; }
    return n;
}
