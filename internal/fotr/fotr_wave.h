#ifndef FOTR_WAVE_H
#define FOTR_WAVE_H
#include <stddef.h>
#include <stdint.h>
#define FOTR_MAX_SEALED 8192u
#define FOTR_WAV_SIZE(n) (44u + ((n) + 7u) * 768u)
/* Separate buffers. Returns zero on error. Only pass authenticated-session
   ciphertext. Decoded bytes are untrusted until the session authenticates
   them and checks replay state under context "finux/fotr/message/1". */
size_t fotr_wave_encode(const uint8_t *sealed,size_t n,uint8_t *out,size_t capacity);
size_t fotr_wave_decode(const uint8_t *wav,size_t n,uint8_t *out,size_t capacity);
#endif
