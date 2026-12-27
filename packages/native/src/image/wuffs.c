// Decodes one PNG, JPEG or GIF through Wuffs, unchanged, into straight
// (not premultiplied) RGBA: a GIF's first frame on its logical screen,
// transparent where the frame does not reach. An image cut short or damaged
// once its pixels have begun is drawn as far as it goes, as Flash draws it.
// Wuffs is memory safe, so a corrupt image is an error, never a stray read
// or write; it allocates nothing itself, and the decoder, its work buffer
// and the pixels come from root.zig's arena.
#include <stddef.h>
#include <stdint.h>

#define WUFFS_IMPLEMENTATION
#define WUFFS_CONFIG__STATIC_FUNCTIONS
#define WUFFS_CONFIG__MODULES
#define WUFFS_CONFIG__MODULE__BASE
#define WUFFS_CONFIG__MODULE__ADLER32
#define WUFFS_CONFIG__MODULE__CRC32
#define WUFFS_CONFIG__MODULE__DEFLATE
#define WUFFS_CONFIG__MODULE__ZLIB
#define WUFFS_CONFIG__MODULE__PNG
#define WUFFS_CONFIG__MODULE__JPEG
#define WUFFS_CONFIG__MODULE__LZW
#define WUFFS_CONFIG__MODULE__GIF
#include "release/c/wuffs-v0.4.c"

// The formats, as root.zig numbers them.
enum { FORMAT_PNG = 0, FORMAT_JPEG = 1, FORMAT_GIF = 2 };

// Statuses, as root.zig's.
enum { DONE = 0, CORRUPT = -1, NO_MEMORY = -3, FORMAT = -5, SIZE = -6 };

// root.zig's arena: n bytes, 16-aligned, or NULL.
void *swf2es_image_alloc(size_t n);

static wuffs_base__image_decoder *decoder(int format) {
  // Each decoder zeroed by its initialize, which Wuffs asks of memory it did not allocate.
  switch (format) {
  case FORMAT_PNG: {
    wuffs_png__decoder *d = swf2es_image_alloc(sizeof__wuffs_png__decoder());
    if (!d || wuffs_png__decoder__initialize(d, sizeof__wuffs_png__decoder(), WUFFS_VERSION, 0)
                  .repr) {
      return NULL;
    }

    return wuffs_png__decoder__upcast_as__wuffs_base__image_decoder(d);
  }
  case FORMAT_JPEG: {
    wuffs_jpeg__decoder *d = swf2es_image_alloc(sizeof__wuffs_jpeg__decoder());
    if (!d || wuffs_jpeg__decoder__initialize(d, sizeof__wuffs_jpeg__decoder(), WUFFS_VERSION, 0)
                  .repr) {
      return NULL;
    }

    return wuffs_jpeg__decoder__upcast_as__wuffs_base__image_decoder(d);
  }
  case FORMAT_GIF: {
    wuffs_gif__decoder *d = swf2es_image_alloc(sizeof__wuffs_gif__decoder());
    if (!d || wuffs_gif__decoder__initialize(d, sizeof__wuffs_gif__decoder(), WUFFS_VERSION, 0)
                  .repr) {
      return NULL;
    }

    wuffs_base__image_decoder *base = wuffs_gif__decoder__upcast_as__wuffs_base__image_decoder(d);
    // As browsers read GIFs: LZW data past a frame's last pixel is ignored, not an error.
    wuffs_base__image_decoder__set_quirk(base, WUFFS_GIF__QUIRK_IGNORE_TOO_MUCH_PIXEL_DATA, 1);
    return base;
  }
  default:
    return NULL;
  }
}

// As Flash reads a PNG, measured in adl: each chunk's CRC checked, an
// ancillary one's too, which Wuffs skips unchecked, from IHDR through the
// run of IDATs, and nothing after it, where Flash wants only a byte or
// more past the last IDAT, not a whole IEND. (Flash also shows a PNG
// whose zlib stream ends before an IDAT with a wrong CRC, which this
// refuses.)
static bool png_chunks(const uint8_t *data, size_t size) {
  wuffs_crc32__ieee_hasher *crc = swf2es_image_alloc(sizeof__wuffs_crc32__ieee_hasher());
  if (!crc || size < 8) {
    return false;
  }

  bool idat = false;
  size_t at = 8;
  while (size - at >= 8) {
    uint32_t length = wuffs_base__peek_u32be__no_bounds_check(data + at);
    const uint8_t *type = data + at + 4;
    bool is_idat = memcmp(type, "IDAT", 4) == 0;
    if (idat && !is_idat) {
      return true;
    }

    if (length > size - at - 12 || size - at < 12) {
      return false;
    }

    if (wuffs_crc32__ieee_hasher__initialize(crc, sizeof__wuffs_crc32__ieee_hasher(),
                                             WUFFS_VERSION, 0)
            .repr ||
        wuffs_crc32__ieee_hasher__update_u32(
            crc, wuffs_base__make_slice_u8((uint8_t *)type, (size_t)length + 4)) !=
            wuffs_base__peek_u32be__no_bounds_check(type + 4 + length)) {
      return false;
    }

    idat = is_idat;
    at += (size_t)length + 12;
  }

  return idat && at < size;
}

// Wuffs' filter for a PNG's Paeth rows, chosen by their pixels' size.
static wuffs_base__empty_struct (*paeth)(wuffs_png__decoder *, wuffs_base__slice_u8,
                                         wuffs_base__slice_u8);

// The same for a pass's first row too, which has none above it: Paeth comes
// to the Sub filter there, where Wuffs' does nothing. Wuffs makes that row a
// Sub one as a pass ends well, but not as it filters what came of one that
// an error stopped.
static wuffs_base__empty_struct png_paeth(wuffs_png__decoder *self, wuffs_base__slice_u8 row,
                                          wuffs_base__slice_u8 above) {
  return above.len ? paeth(self, row, above) : wuffs_png__decoder__filter_1(self, row);
}

// Zeros put after a JPEG's last scan, over what follows it, or in the bytes
// index.ts leaves after a file for a scan that ends with it. Wuffs reads up
// to 7 bytes ahead of the bits it wants: with these a scan that is whole
// decodes to its last block, and one that is not decodes at most a block or
// so of zeros before the rest is left grey.
enum { JPEG_PAD = 8 };

// Where the data of a JPEG's first scan starts, after its SOS, walking the
// markers as Wuffs walks them, and in *end where its last scan's stops: at
// a marker, of whatever kind, or with the file. 0 for a JPEG without a scan
// before its EOI: Wuffs decodes one without an error and without writing a
// pixel, which Flash refuses (IOError 2124). An image begun within a scan
// ends the first, whose rest is grey. A DNL, which gives the height
// again after the first scan and which Wuffs stops at, is made a comment.
static size_t jpeg_scans(uint8_t *data, size_t size, size_t *end) {
  size_t first = 0;
  bool scanning = false;
  size_t at = 2;
  while (at < size) {
    size_t mark = at;
    if (data[at++] != 0xff) {
      continue;
    }

    while (at < size && data[at] == 0xff) {
      at++;
    }

    uint8_t marker = at < size ? data[at++] : 0xd9;
    if (marker == 0 || (marker >= 0xd0 && marker <= 0xd7) || (marker == 0xd8 && !scanning)) {
      continue;
    }

    if (scanning) {
      *end = mark;
      scanning = false;
    }

    if (marker == 0xd8 || marker == 0xd9 || size - at < 2) {
      break;
    } else if (marker == 0xdc) {
      data[at - 1] = 0xfe;
    }

    uint32_t length = wuffs_base__peek_u16be__no_bounds_check(data + at);
    if (length < 2 || length > size - at) {
      break;
    }

    at += length;
    if (marker == 0xda) {
      first = first ? first : at;
      scanning = true;
      *end = size;
    }
  }

  return first;
}

// Where the data of a GIF's first frame starts, after its literal width; 0
// for one that does not go on to it.
static size_t gif_data(const uint8_t *data, size_t size) {
  if (size < 13) {
    return 0;
  }

  size_t at = 13 + (data[10] & 0x80 ? (size_t)6 << (data[10] & 7) : 0);
  while (at < size) {
    uint8_t block = data[at++];
    if (block == 0x2c) {
      if (size - at < 10) {
        return 0;
      }

      at += 10 + (data[at + 8] & 0x80 ? (size_t)6 << (data[at + 8] & 7) : 0);
      return at <= size ? at : 0;
    } else if (block != 0x21) {
      return 0;
    }

    // An extension: its label, then blocks to an empty one.
    at++;
    while (at < size && data[at] != 0) {
      at += (size_t)data[at] + 1;
    }

    at++;
  }

  return 0;
}

typedef struct {
  int format;
  wuffs_base__image_decoder *decoder;
  wuffs_base__io_buffer src;
  // Where src ends once its frame has begun.
  size_t end;
  wuffs_base__image_config config;
  uint32_t width;
  uint32_t height;
  wuffs_base__pixel_buffer pixels;
  wuffs_base__slice_u8 work;
} image;

// Read as far as an image's size, which must be of at most `limit` pixels.
static int image_size(image *self, uint8_t *data, size_t size, int format, uint64_t limit) {
  self->format = format;
  self->decoder = decoder(format);
  if (!self->decoder) {
    return format < FORMAT_PNG || format > FORMAT_GIF ? FORMAT : NO_MEMORY;
  }

  // The input is what comes before the frame's data, for image_frame to go on from.
  size_t start = size;
  self->end = size;
  if (format == FORMAT_PNG) {
    start = png_chunks(data, size) ? size : 0;
  } else if (format == FORMAT_GIF) {
    start = gif_data(data, size);
  } else if ((start = jpeg_scans(data, size, &self->end))) {
    memset(data + self->end, 0, JPEG_PAD);
    self->end += JPEG_PAD;
  }

  if (!start) {
    return CORRUPT;
  }

  // Checksums are checked, zlib's Adler-32 too, which Chrome ignores but Flash does not.
  self->src = wuffs_base__ptr_u8__reader(data, self->end, false);
  self->src.meta.wi = start;
  self->config = (wuffs_base__image_config){0};
  if (wuffs_base__image_decoder__decode_image_config(self->decoder, &self->config, &self->src)
          .repr) {
    return CORRUPT;
  }

  if (format == FORMAT_PNG) {
    wuffs_png__decoder *png = (wuffs_png__decoder *)self->decoder;
    paeth = png->private_impl.choosy_filter_4;
    png->private_impl.choosy_filter_4 = png_paeth;
  }

  self->width = wuffs_base__pixel_config__width(&self->config.pixcfg);
  self->height = wuffs_base__pixel_config__height(&self->config.pixcfg);
  if (self->width == 0 || self->height == 0 || (uint64_t)self->width * self->height > limit) {
    return SIZE;
  }

  return DONE;
}

// Decode what src has of the frame: NULL once whole, or why it stopped.
static const char *frame_decode(image *self) {
  return wuffs_base__image_decoder__decode_frame(self->decoder, &self->pixels, &self->src,
                                                 WUFFS_BASE__PIXEL_BLEND__SRC, self->work, NULL)
      .repr;
}

// Begin an image's frame, whose pixels go to `pixels`, of `width` by
// `height`: a JPEG's or a GIF's tables and headers are read as far as its
// data. What is wrong with them is all that refuses one: whatever is wrong
// after leaves it drawn as far as it goes, as Flash draws it.
static int image_frame(image *self, uint8_t *pixels, uint32_t width, uint32_t height) {
  wuffs_base__pixel_config config = {0};
  wuffs_base__pixel_config__set(&config, WUFFS_BASE__PIXEL_FORMAT__RGBA_NONPREMUL,
                                WUFFS_BASE__PIXEL_SUBSAMPLING__NONE, width, height);
  if (wuffs_base__pixel_buffer__set_from_slice(
          &self->pixels, &config,
          wuffs_base__make_slice_u8(pixels, (size_t)width * height * 4))
          .repr) {
    return NO_MEMORY;
  }

  uint64_t work_size = wuffs_base__image_decoder__workbuf_len(self->decoder).max_incl;
  if (work_size > SIZE_MAX) {
    return NO_MEMORY;
  }

  uint8_t *work = work_size ? swf2es_image_alloc((size_t)work_size) : NULL;
  if (work_size && !work) {
    return NO_MEMORY;
  }

  self->work = wuffs_base__make_slice_u8(work, (size_t)work_size);
  if (self->format != FORMAT_PNG && frame_decode(self) != wuffs_base__suspension__short_read) {
    return CORRUPT;
  }

  self->src.meta.wi = self->end;
  self->src.meta.closed = true;
  return DONE;
}

// The size swf2es_image_decode gives, its pixels not decoded.
int swf2es_image_size(uint8_t *data, size_t size, int format, uint64_t limit, uint32_t *width,
                      uint32_t *height) {
  image self;
  uint8_t pixel[4];
  int status = image_size(&self, data, size, format, limit);
  if (status == DONE && format != FORMAT_PNG) {
    status = image_frame(&self, pixel, 1, 1);
  }

  if (status == DONE) {
    *width = self.width;
    *height = self.height;
  }

  return status;
}

// Whether a PNG that decoding stopped at is shown as far as it goes, as
// Flash shows one with more or less data than its rows want or an unknown
// filter. One with a wrong Adler-32 or bad codes it refuses. A bad checksum
// is no chunk's, as png_chunks checked those: an interlaced PNG whose data
// ends with a pass has Wuffs look past its last IDAT for the next.
static bool png_shown(const char *error) {
  return error == wuffs_base__error__too_much_data ||
         error == wuffs_base__error__not_enough_data || error == wuffs_png__error__bad_filter ||
         error == wuffs_png__error__bad_chunk || error == wuffs_png__error__bad_checksum ||
         error == wuffs_png__error__truncated_input;
}

int swf2es_image_decode(uint8_t *data, size_t size, int format, uint64_t limit, uint8_t **out,
                        uint32_t *width, uint32_t *height) {
  image self;
  int status = image_size(&self, data, size, format, limit);
  if (status != DONE) {
    return status;
  }

  size_t count = (size_t)self.width * self.height;
  uint8_t *pixels = swf2es_image_alloc(count * 4);
  if (!pixels) {
    return NO_MEMORY;
  }

  // Transparent black where a GIF's first frame leaves the screen
  // uncovered, and wherever else a decoder writes no pixel, so that no
  // image shows what the arena held before. A JPEG's are all written, grey
  // where its data does not reach.
  memset(pixels, 0, count * 4);
  status = image_frame(&self, pixels, self.width, self.height);
  if (status != DONE) {
    return status;
  }

  const char *error = frame_decode(&self);
  if (error && format == FORMAT_PNG) {
    if (!png_shown(error)) {
      return CORRUPT;
    }

    // Its missing rows are of zeros, black where it has no alpha.
    if (wuffs_base__image_config__first_frame_is_opaque(&self.config)) {
      for (size_t i = 0; i < count; i++) {
        pixels[i * 4 + 3] = 255;
      }
    }
  }

  *out = pixels;
  *width = self.width;
  *height = self.height;
  return DONE;
}
