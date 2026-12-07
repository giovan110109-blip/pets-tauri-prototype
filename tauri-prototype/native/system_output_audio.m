#import <CoreAudio/CoreAudio.h>
#import <AudioToolbox/AudioHardwareService.h>
#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#import <Foundation/Foundation.h>
#include <math.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    AudioObjectID tap;
    AudioObjectID device;
    AudioDeviceIOProcID io;
    bool started;
    _Atomic uint32_t peak;
} PetsOutputCapture;

int pets_system_audio_supported(void) {
    if (@available(macOS 14.2, *)) return 1;
    return 0;
}

uint32_t pets_system_audio_default_output(void) {
    AudioObjectPropertyAddress address = {
        kAudioHardwarePropertyDefaultOutputDevice,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    AudioObjectID output = kAudioObjectUnknown;
    UInt32 size = sizeof(output);
    AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, NULL, &size, &output);
    return output;
}

int pets_system_audio_output_muted(uint32_t device) {
    AudioObjectPropertyAddress address = {
        kAudioDevicePropertyMute, kAudioObjectPropertyScopeOutput, kAudioObjectPropertyElementMain
    };
    UInt32 muted = 0;
    UInt32 size = sizeof(muted);
    if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &muted) == noErr && muted) return 1;

    // An unsupported main-channel scalar may overwrite the buffer with 0
    // even though HAL returns an error. Bluetooth devices can expose volume
    // only per channel; their virtual main volume still represents the mix.
    const AudioObjectPropertySelector selectors[] = {
        kAudioDevicePropertyVolumeScalar,
        kAudioHardwareServiceDeviceProperty_VirtualMainVolume
    };
    for (size_t i = 0; i < sizeof(selectors) / sizeof(selectors[0]); ++i) {
        address.mSelector = selectors[i];
        Float32 volume = 1.0f;
        size = sizeof(volume);
        if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &volume) == noErr &&
            size == sizeof(volume) && isfinite(volume) && volume >= 0.0f) {
            return volume == 0.0f;
        }
    }
    // Unknown volume is not mute. The actual system-output peak still gates animation.
    return 0;
}

// Some Bluetooth output streams produce no input through a stream-bound tap.
static bool bluetooth_output(AudioObjectID device) {
    AudioObjectPropertyAddress address = {
        kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    UInt32 transport = 0;
    UInt32 size = sizeof(transport);
    return AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &transport) == noErr &&
        (transport == kAudioDeviceTransportTypeBluetooth || transport == kAudioDeviceTransportTypeBluetoothLE);
}

static OSStatus read_peak(AudioObjectID device, const AudioTimeStamp *now,
                          const AudioBufferList *input, const AudioTimeStamp *input_time,
                          AudioBufferList *output, const AudioTimeStamp *output_time, void *opaque) {
    PetsOutputCapture *capture = opaque;
    float peak = 0;
    if (!input) return noErr;
    for (UInt32 channel = 0; channel < input->mNumberBuffers; ++channel) {
        const AudioBuffer *buffer = &input->mBuffers[channel];
        if (!buffer->mData) continue;
        const float *samples = buffer->mData;
        for (size_t i = 0; i < buffer->mDataByteSize / sizeof(float); ++i) {
            const float level = fabsf(samples[i]);
            if (isfinite(level) && level > peak) peak = level;
        }
    }
    if (peak > 0) {
        const float bounded = fminf(peak, 1);
        uint32_t bits;
        memcpy(&bits, &bounded, sizeof(bits));
        uint32_t previous = atomic_load_explicit(&capture->peak, memory_order_relaxed);
        while (bits > previous && !atomic_compare_exchange_weak_explicit(
                   &capture->peak, &previous, bits, memory_order_relaxed, memory_order_relaxed)) {}
    }
    return noErr;
}

static void close_capture(PetsOutputCapture *capture) API_AVAILABLE(macos(14.2));
static void close_capture(PetsOutputCapture *capture) {
    if (!capture) return;
    if (capture->started) AudioDeviceStop(capture->device, capture->io);
    const bool detached = !capture->io ||
        AudioDeviceDestroyIOProcID(capture->device, capture->io) == noErr;
    const bool destroyed = capture->device == kAudioObjectUnknown ||
        AudioHardwareDestroyAggregateDevice(capture->device) == noErr;
    if (capture->tap != kAudioObjectUnknown) AudioHardwareDestroyProcessTap(capture->tap);
    // In case HAL cannot detach the callback or its private device, keep its
    // tiny context alive rather than risk a callback accessing freed memory.
    if (detached || destroyed) free(capture);
}

void *pets_system_audio_open(uint32_t output, int32_t *error) {
    @autoreleasepool {
        if (@available(macOS 14.2, *)) {
            AudioObjectPropertyAddress uid_address = {
                kAudioDevicePropertyDeviceUID, kAudioObjectPropertyScopeGlobal,
                kAudioObjectPropertyElementMain
            };
            CATapDescription *description;
            OSStatus status;
            if (bluetooth_output(output)) {
                // Read the outgoing stereo mix before it is bound to a Bluetooth
                // stream. The tap is still private, unmuted, and only samples peak.
                description = [[CATapDescription alloc] initStereoGlobalTapButExcludeProcesses:@[]];
            } else {
                CFStringRef uid = NULL;
                UInt32 uid_size = sizeof(uid);
                status = AudioObjectGetPropertyData(output, &uid_address, 0, NULL, &uid_size, &uid);
                if (status != noErr || !uid) {
                    *error = status != noErr ? status : kAudioHardwareBadDeviceError;
                    return NULL;
                }
                NSString *device_uid = CFBridgingRelease(uid);
                description = [[CATapDescription alloc]
                    initExcludingProcesses:@[] andDeviceUID:device_uid withStream:0];
            }
            if (!description) { *error = kAudioHardwareUnsupportedOperationError; return NULL; }
            PetsOutputCapture *capture = calloc(1, sizeof(*capture));
            if (!capture) { *error = -1; return NULL; }
            atomic_init(&capture->peak, 0);
            description.name = @"Pets system output";
            [description setPrivate:YES];
            description.muteBehavior = CATapUnmuted;
            status = AudioHardwareCreateProcessTap(description, &capture->tap);
            if (status != noErr) goto failed;

            AudioStreamBasicDescription format = {0};
            UInt32 format_size = sizeof(format);
            AudioObjectPropertyAddress address = {
                kAudioTapPropertyFormat, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
            };
            status = AudioObjectGetPropertyData(capture->tap, &address, 0, NULL, &format_size, &format);
            if (status != noErr) goto failed;
            if (format.mFormatID != kAudioFormatLinearPCM ||
                (format.mFormatFlags & kAudioFormatFlagIsFloat) == 0 ||
                (format.mFormatFlags & kAudioFormatFlagIsBigEndian) != 0 ||
                format.mBitsPerChannel != 32) {
                status = kAudioHardwareUnsupportedOperationError;
                goto failed;
            }

            {
                address.mSelector = kAudioTapPropertyUID;
                CFStringRef tap_uid = NULL;
                UInt32 tap_uid_size = sizeof(tap_uid);
                status = AudioObjectGetPropertyData(capture->tap, &address, 0, NULL,
                                                    &tap_uid_size, &tap_uid);
                if (status != noErr || !tap_uid) {
                    if (status == noErr) status = kAudioHardwareBadObjectError;
                    goto failed;
                }
                NSString *tap_id = CFBridgingRelease(tap_uid);
                NSDictionary *aggregate = @{
                    @kAudioAggregateDeviceNameKey: @"Pets system output monitor",
                    @kAudioAggregateDeviceUIDKey: [NSUUID UUID].UUIDString,
                    @kAudioAggregateDeviceIsPrivateKey: @YES,
                    @kAudioAggregateDeviceTapAutoStartKey: @YES,
                    @kAudioAggregateDeviceTapListKey: @[@{
                        @kAudioSubTapUIDKey: tap_id,
                        @kAudioSubTapDriftCompensationKey: @YES
                    }]
                };
                status = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)aggregate,
                                                             &capture->device);
            }
            if (status != noErr) goto failed;
            status = AudioDeviceCreateIOProcID(capture->device, read_peak, capture, &capture->io);
            if (status != noErr) goto failed;
            status = AudioDeviceStart(capture->device, capture->io);
            if (status != noErr) goto failed;
            capture->started = true;
            *error = noErr;
            return capture;
        failed:
            close_capture(capture);
            *error = status;
            return NULL;
        }
        *error = -1;
        return NULL;
    }
}

float pets_system_audio_poll(void *opaque) {
    PetsOutputCapture *capture = opaque;
    const uint32_t bits = atomic_exchange_explicit(&capture->peak, 0, memory_order_relaxed);
    float peak;
    memcpy(&peak, &bits, sizeof(peak));
    return peak;
}

void pets_system_audio_close(void *opaque) {
    if (@available(macOS 14.2, *)) close_capture(opaque);
}
