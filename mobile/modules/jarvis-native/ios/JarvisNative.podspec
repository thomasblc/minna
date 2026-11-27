Pod::Spec.new do |s|
  s.name           = 'JarvisNative'
  s.version        = '0.1.0'
  s.summary        = 'Jarvis native tools: memory, state, Apple Maps routes, SDXS images on the Neural Engine'
  s.author         = 'Thomas Blanc'
  s.homepage       = 'https://github.com/thomasblc/minna'
  s.platforms      = { :ios => '17.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{h,m,mm,swift}'
  s.public_header_files = 'JarvisImage.h'
  # stable-diffusion.cpp (QVAC fork, CoreML sidecars), built by scripts/build-sd-ios.sh into sdlib/.
  s.vendored_libraries = 'sdlib/*.a'
  s.frameworks = 'CoreML', 'Metal', 'MetalKit', 'Accelerate', 'Foundation', 'UIKit', 'LocalAuthentication', 'Security'
  s.libraries = 'c++'
  s.pod_target_xcconfig = {
    'HEADER_SEARCH_PATHS' => '"$(PODS_TARGET_SRCROOT)/sdinclude"',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17'
  }
end
