// What Wuffs declares beyond include/stdlib.h, for wasm32-freestanding: its
// convenience constructors call calloc, which wuffs.c never calls, so they
// are compiled out and nothing defines it.
#ifndef SWF2ES_IMAGE_STDLIB_H
#define SWF2ES_IMAGE_STDLIB_H

#include_next <stdlib.h>

void *calloc(size_t count, size_t n);

#endif
