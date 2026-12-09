// What Wuffs declares beyond include/string.h, for wasm32-freestanding:
// strcmp, for its status messages, which compiler-rt defines.
#ifndef SWF2ES_IMAGE_STRING_H
#define SWF2ES_IMAGE_STRING_H

#include_next <string.h>

int strcmp(const char *a, const char *b);

#endif
