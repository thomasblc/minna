#import "JarvisImage.h"
#import <UIKit/UIKit.h>
#include "stable-diffusion.h"
#include <chrono>

static sd_ctx_t *g_sd = nullptr;
static NSLock *g_lock = [NSLock new];

static void sd_log(enum sd_log_level_t level, const char *text, void *) {
  if (level >= SD_LOG_WARN || strstr(text, "coreml")) fprintf(stdout, "[sd] %s", text);
}

@implementation JarvisImage

+ (NSString *)loadModel:(NSString *)gguf unet:(NSString *)unet decoder:(NSString *)decoder {
  [g_lock lock];
  if (g_sd) { [g_lock unlock]; return nil; }
  sd_set_log_callback(sd_log, nullptr);
  sd_ctx_params_t p;
  sd_ctx_params_init(&p);
  p.model_path = gguf.UTF8String;
  p.coreml_unet_path = unet.UTF8String;
  p.coreml_tae_decoder_path = decoder.UTF8String;
  p.vae_decode_only = true;
  p.free_params_immediately = false;
  p.n_threads = 4;
  g_sd = new_sd_ctx(&p);
  [g_lock unlock];
  return g_sd ? nil : @"The image model failed to load.";
}

+ (void)unload {
  [g_lock lock];
  if (g_sd) { free_sd_ctx(g_sd); g_sd = nullptr; }
  [g_lock unlock];
}

+ (BOOL)loaded { return g_sd != nullptr; }

+ (NSDictionary *)generate:(NSString *)prompt seed:(int64_t)seed outPath:(NSString *)outPath {
  [g_lock lock];
  if (!g_sd) { [g_lock unlock]; return @{ @"error": @"The image model is not loaded." }; }
  sd_img_gen_params_t params;
  sd_img_gen_params_init(&params);
  params.prompt = prompt.UTF8String;
  params.width = 512;
  params.height = 512;
  params.seed = seed;
  params.batch_count = 1;
  params.sample_params.sample_steps = 1;
  params.sample_params.guidance.txt_cfg = 1.0f;
  params.sample_params.sample_method = sd_get_default_sample_method(g_sd);
  params.sample_params.scheduler = sd_get_default_scheduler(g_sd, params.sample_params.sample_method);
  auto t0 = std::chrono::steady_clock::now();
  sd_image_t *img = generate_image(g_sd, &params);
  double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  [g_lock unlock];
  if (!img || !img->data) return @{ @"error": @"The image could not be generated." };

  // RGB bytes -> PNG file.
  size_t w = img->width, h = img->height, c = img->channel;
  NSMutableData *rgba = [NSMutableData dataWithLength:w * h * 4];
  uint8_t *dst = (uint8_t *)rgba.mutableBytes;
  for (size_t i = 0; i < w * h; i++) {
    dst[i * 4 + 0] = img->data[i * c + 0];
    dst[i * 4 + 1] = img->data[i * c + (c > 1 ? 1 : 0)];
    dst[i * 4 + 2] = img->data[i * c + (c > 2 ? 2 : 0)];
    dst[i * 4 + 3] = 255;
  }
  free(img->data);
  free(img);
  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
  CGContextRef ctx = CGBitmapContextCreate(dst, w, h, 8, w * 4, cs, kCGImageAlphaNoneSkipLast);
  CGImageRef cg = CGBitmapContextCreateImage(ctx);
  NSData *png = UIImagePNGRepresentation([UIImage imageWithCGImage:cg]);
  CGImageRelease(cg); CGContextRelease(ctx); CGColorSpaceRelease(cs);
  if (![png writeToFile:outPath atomically:YES]) return @{ @"error": @"The image could not be saved." };
  return @{ @"path": outPath, @"ms": @(ms) };
}

@end
