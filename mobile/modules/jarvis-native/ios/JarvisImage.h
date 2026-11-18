// SDXS image generation through the QVAC fork of stable-diffusion.cpp, UNet and tiny decoder on
// the Neural Engine (Core ML sidecars). Plain Objective-C so the Swift module can call it.
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface JarvisImage : NSObject
/// Loads the model; returns nil on success, else an error message. Safe to call twice.
+ (nullable NSString *)loadModel:(NSString *)gguf unet:(NSString *)unet decoder:(NSString *)decoder;
/// Frees the model and its memory.
+ (void)unload;
+ (BOOL)loaded;
/// One 512x512 image, 1 step, written as a PNG. Returns { path, ms } or { error }.
+ (NSDictionary *)generate:(NSString *)prompt seed:(int64_t)seed outPath:(NSString *)outPath;
@end

NS_ASSUME_NONNULL_END
