// The Mac's own views for what GPUI can't draw: a video in AVKit's player and
// a PDF in PDFKit's view, each placed over a GPUI layout slot as the web
// runtime's pages are (desktop/web/native/appkit_hooks.m). media_view.rs
// places, hides and closes them. open_gate.rs is the only caller of
// tb_media_open, with the file the gate opened and checked (decide_media),
// so nothing here decides what may be read.
//
// They read only that open file, never its path again: a film through an
// asset whose bytes come from it (TBFileSource), with QuickTime's references
// to other files forbidden; a PDF from its bytes, read off the main thread.
// Office and iWork thumbnails use Quick Look on a private snapshot of that
// descriptor, then a plain image view without links or document actions.
// A PDF's links go back to the open gate, never to the system, from a click
// or from its right-click menu, and a film dragged out is a copy of the open
// file, never its path (Codex's reviews, 12 Nov).
//
// They behave as the Swift app's do: FilePreviewView in the pane (sound
// on, paused on its first frame, sized to the film's shape so no black bars
// show, its controls in a bar of ours under it, as AVKit's sat on the picture, the picture dragging out as the
// file), and ReviewVideo in the review window (looping from the start, with
// controls and sound on the stage, muted with none among them all).
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <AppKit/AppKit.h>
#import <PDFKit/PDFKit.h>
#import <QuickLookThumbnailing/QuickLookThumbnailing.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

// How a view is used: media_view.rs's Kind, in the same order.
enum {
  TBPaneVideo = 0,
  TBStageVideo = 1,
  TBCellVideo = 2,
  TBPaneDocument = 3,
  TBPaneQuickLook = 4,
  TBPaneAudio = 5,
};

// The pane's own players, a film's or a sound file's: Space plays them, a
// press on them can drag the file out.
static BOOL tb_in_pane(int kind) {
  return kind == TBPaneVideo || kind == TBPaneAudio;
}

// What a view is showing, for the scripted app's dump (media_view.rs's
// NativeState, field for field).
typedef struct {
  double width;
  double height;
  bool playing;
  bool muted;
  bool controls;
  bool looping;
  float volume;
  int pages;
  bool failed;
  bool loading;
} TBMediaState;

// Implemented in Rust (media_view.rs): a PDF's link clicked, for the open
// gate, with the PDF's folder for a relative one; and a view's state
// changed in a way the window should draw again for (a film that failed).
extern void tb_media_said_link(const char *url, const char *base);
extern void tb_media_said_changed(void);
// Implemented in Rust (media_view.rs): a private copy of the open file `fd`
// named `name`, for a drag out (threadbear_core::private_file::snapshot), its
// path written into `out`; false if it couldn't be made.
extern bool tb_media_snapshot(int fd, const char *name, char *out, int capacity);
extern int tb_preview_snapshot(int fd, const char *name, char *out, int capacity, uint64_t limit);

// The biggest PDF read into memory to show.
static const long long TBDocumentLimit = 256LL * 1024 * 1024;

// ---------------------------------------------------------------- the file

// The most of one film's bytes AVFoundation may be holding at once. It keeps
// what it's handed for as long as it likes, so a request it never cancels
// would otherwise pull in the whole file. Past this, the next megabyte waits
// until some is let go: slower, never cut short. Well above anything it has
// to hold whole, such as a long film's index.
#ifndef TB_FILE_HELD_LIMIT
#define TB_FILE_HELD_LIMIT (256LL * 1024 * 1024)
#endif
static const long long TBFileHeldLimit = TB_FILE_HELD_LIMIT;
// How long a request waits at that limit with nothing let go before it fails.
// AVFoundation may never let go (it promises nothing), and a request waiting
// keeps the source and its file open: failing it ends that, and the film
// shows as failed rather than the app running out of memory (Codex's third
// review, 17 Nov).
#ifndef TB_FILE_HELD_WAIT_NS
#define TB_FILE_HELD_WAIT_NS (10 * NSEC_PER_SEC)
#endif

// How many bytes handed to AVFoundation it still holds, counted down as it
// lets each go. Its own object, as AVFoundation may let go of the last after
// the source has gone.
@interface TBHeldBytes : NSObject {
 @public
  _Atomic long long count;
}
@end

@implementation TBHeldBytes
@end

// The checked file, held open, serving a film's bytes to AVFoundation as it
// asks for them, from a queue of its own. Closes the file when it goes.
@interface TBFileSource : NSObject <AVAssetResourceLoaderDelegate>
@property(nonatomic, readonly) TBHeldBytes *held;
@property(nonatomic, readonly) int fd;
@property(nonatomic, readonly) long long length;
@property(nonatomic, readonly, copy) NSString *contentType;
@property(nonatomic, readonly) dispatch_queue_t queue;
// The file as the gate opened it, to tell if it's been written to since.
@property(nonatomic, readonly) struct stat opened;
@end

@implementation TBFileSource

- (instancetype)initWithDescriptor:(int)fd length:(long long)length path:(NSString *)path {
  if ((self = [super init])) {
    _fd = fd;
    _length = length;
    NSString *ext = path.pathExtension.lowercaseString;
    NSDictionary<NSString *, NSString *> *types = @{
      @"mov" : AVFileTypeQuickTimeMovie,
      @"m4v" : AVFileTypeAppleM4V,
      @"wav" : AVFileTypeWAVE,
      @"mp3" : AVFileTypeMPEGLayer3,
      @"m4a" : AVFileTypeAppleM4A,
      @"aif" : AVFileTypeAIFF,
      @"aiff" : AVFileTypeAIFF,
      @"caf" : AVFileTypeCoreAudioFormat,
      @"flac" : @"org.xiph.flac",
      @"aac" : @"public.aac-audio",
    };
    _contentType = types[ext] ?: AVFileTypeMPEG4;
    _queue = dispatch_queue_create("threadbear.media.file", DISPATCH_QUEUE_SERIAL);
    _held = [TBHeldBytes new];
    if (fstat(fd, &_opened) != 0) {
      memset(&_opened, 0, sizeof _opened);
    }
  }
  return self;
}

- (void)dealloc {
  if (_fd >= 0) {
    close(_fd);
  }
}

// Each request is answered a megabyte at a time, one block on the queue per
// megabyte, so a cancel lands between them. Answered in one go, AVFoundation
// asked for everything to the end and held all of it: an 8 GB export in a
// thread took the app past 48 GB until it died (17 Nov). Telling it the
// whole file is on hand (entireLengthAvailableOnDemand) makes it ask for
// just the ranges it needs instead: about 10 MB held for a 1.8 GB film
// played and sought, against 1.8 GB before, and TBFileHeldLimit caps it if
// it doesn't. A request is never finished short of what it asked for:
// AVFoundation takes that as the file's end.
- (BOOL)resourceLoader:(AVAssetResourceLoader *)loader shouldWaitForLoadingOfRequestedResource:(AVAssetResourceLoadingRequest *)request {
  AVAssetResourceLoadingContentInformationRequest *info = request.contentInformationRequest;
  if (info) {
    info.contentType = self.contentType;
    info.contentLength = self.length;
    info.byteRangeAccessSupported = YES;
    info.entireLengthAvailableOnDemand = YES;
  }
  AVAssetResourceLoadingDataRequest *data = request.dataRequest;
  if (!data) {
    [request finishLoading];
    return YES;
  }
  long long end = data.requestsAllDataToEndOfResource ? self.length : MIN(self.length, data.requestedOffset + (long long)data.requestedLength);
  [self serve:request upTo:end waitingSince:0];
  return YES;
}

// The next megabyte of a request, then the rest from a later block.
// `waitingSince` is when it started waiting at the hold limit, or 0.
- (void)serve:(AVAssetResourceLoadingRequest *)request upTo:(long long)end waitingSince:(uint64_t)waitingSince {
  if (request.isCancelled || request.isFinished) {
    return;
  }
  long long at = request.dataRequest.currentOffset;
  if (at >= end) {
    [request finishLoading];
    return;
  }
  TBHeldBytes *held = self.held;
  if (atomic_load(&held->count) >= TBFileHeldLimit) {
    uint64_t now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    uint64_t since = waitingSince ? waitingSince : now;
    if (now - since >= TB_FILE_HELD_WAIT_NS) {
      [request finishLoadingWithError:[NSError errorWithDomain:NSPOSIXErrorDomain code:ENOMEM userInfo:nil]];
      return;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_MSEC), self.queue, ^{
      [self serve:request upTo:end waitingSince:since];
    });
    return;
  }
  @autoreleasepool {
    size_t chunk = (size_t)MIN(1024LL * 1024, end - at);
    void *buffer = malloc(chunk);
    ssize_t got = buffer ? pread(self.fd, buffer, chunk, at) : -1;
    if (got <= 0) {
      int failure = got < 0 ? (buffer ? errno : ENOMEM) : EIO;
      free(buffer);
      [request finishLoadingWithError:[NSError errorWithDomain:NSPOSIXErrorDomain code:failure userInfo:nil]];
      return;
    }
    atomic_fetch_add(&held->count, (long long)got);
    // Counted back down when AVFoundation lets the bytes go.
    NSData *bytes = [[NSData alloc] initWithBytesNoCopy:buffer
                                                 length:(NSUInteger)got
                                            deallocator:^(void *gone, NSUInteger length) {
                                              free(gone);
                                              atomic_fetch_sub(&held->count, (long long)length);
                                            }];
    [request.dataRequest respondWithData:bytes];
  }
  dispatch_async(self.queue, ^{
    [self serve:request upTo:end waitingSince:0];
  });
}

// The open file as it was when the gate opened it: the same size, last
// change and status change, so not written to since. The status change
// (ctime) is the one its owner can't set back after a write, as they can
// the last change (Codex's third review, 12 Nov).
- (BOOL)isUnchanged {
  struct stat now;
  struct stat was = self.opened;
  return fstat(self.fd, &now) == 0 && was.st_ino != 0 && was.st_dev == now.st_dev && was.st_ino == now.st_ino && was.st_size == now.st_size &&
         was.st_mtimespec.tv_sec == now.st_mtimespec.tv_sec && was.st_mtimespec.tv_nsec == now.st_mtimespec.tv_nsec &&
         was.st_ctimespec.tv_sec == now.st_ctimespec.tv_sec && was.st_ctimespec.tv_nsec == now.st_ctimespec.tv_nsec;
}

// A private copy of the open file, named `name`, for handing to another app
// (tb_media_snapshot), or nil if the file's been written to since it was
// checked or the copy couldn't be made.
- (NSString *)snapshotNamed:(NSString *)name {
  if (![self isUnchanged]) {
    return nil;
  }
  char path[PATH_MAX];
  if (!tb_media_snapshot(self.fd, name.fileSystemRepresentation, path, (int)sizeof path)) {
    return nil;
  }
  // Written to while it was copied: the copy may hold some of both.
  if (![self isUnchanged]) {
    unlink(path);
    return nil;
  }
  return [NSString stringWithUTF8String:path];
}

@end

#ifndef TB_QUICKLOOK_WAIT_NS
#define TB_QUICKLOOK_WAIT_NS (5 * NSEC_PER_SEC)
#endif
// One Quick Look worker for pane documents and PDF link hovers. Only a
// descriptor the open gate checked enters; the system sees a private copy.
// The caller chooses a bounded byte limit and raster size, not a pathname
// for Quick Look to reopen. All request state/completions belong to main.
@interface TBQuickLookThumbnail : NSObject
@property(nonatomic, strong) TBFileSource *source;
@property(nonatomic, strong) QLThumbnailGenerationRequest *request;
@property(nonatomic, copy) NSString *path;
@property(nonatomic, copy) void (^completion)(CGImageRef, NSString *);
@property(nonatomic) BOOL accepting;
- (void)cancel;
@end

@implementation TBQuickLookThumbnail
- (void)dealloc {
  if (_path) [[NSFileManager defaultManager] removeItemAtPath:_path.stringByDeletingLastPathComponent error:nil];
}
- (void)finish:(CGImageRef)image failure:(NSString *)failure {
  NSAssert(NSThread.isMainThread, @"Quick Look state belongs to main");
  if (!self.accepting) return;
  self.accepting = NO;
  self.request = nil;
  self.source = nil;
  void (^completion)(CGImageRef, NSString *) = self.completion;
  self.completion = nil;
  if (completion) completion(image, failure);
}
- (void)cancel {
  if (!NSThread.isMainThread) { dispatch_async(dispatch_get_main_queue(), ^{ [self cancel]; }); return; }
  QLThumbnailGenerationRequest *request = self.request;
  [self finish:NULL failure:@"Quick Look couldn't make a preview of this document."];
  if (request) [[QLThumbnailGenerator sharedGenerator] cancelRequest:request];
}
@end

static TBQuickLookThumbnail *tb_quicklook_thumbnail(TBFileSource *source, NSString *name, uint64_t limit, CGSize size, uint64_t timeout, void (^completion)(CGImageRef, NSString *)) {
  TBQuickLookThumbnail *job = [TBQuickLookThumbnail new];
  job.source = source; job.completion = completion; job.accepting = YES;
  dispatch_async(dispatch_get_main_queue(), ^{
    // The worker still owns the source if this timer expires while a slow
    // disk is copying. A late callback owns the job's private path until it
    // finishes or is dropped, including after cancellation.
    // Only a link hover has a deadline. A pane keeps its existing loading
    // behavior for slow document packages until completion or view removal.
    if (timeout) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, timeout), dispatch_get_main_queue(), ^{ if (job.accepting) [job cancel]; });
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      char snapshot[4096] = {0};
      int copied = [source isUnchanged] ? tb_preview_snapshot(source.fd, name.UTF8String, snapshot, sizeof snapshot, limit) : 0;
      NSString *path = copied == 1 ? [NSString stringWithUTF8String:snapshot] : nil;
      BOOL unchanged = [source isUnchanged];
      dispatch_async(dispatch_get_main_queue(), ^{
        job.path = path;
        if (!job.accepting) return;
        if (!path || !unchanged) {
          NSString *failure = copied == -1 ? [NSString stringWithFormat:@"it's over %llu MB, too big to show here.", (unsigned long long)(limit / (1024 * 1024))] : @"a private preview couldn't be made.";
          [job finish:NULL failure:failure];
          return;
        }
        QLThumbnailGenerationRequest *request = [[QLThumbnailGenerationRequest alloc] initWithFileAtURL:[NSURL fileURLWithPath:path] size:size scale:1 representationTypes:QLThumbnailGenerationRequestRepresentationTypeThumbnail];
        job.request = request;
        [[QLThumbnailGenerator sharedGenerator] generateBestRepresentationForRequest:request completionHandler:^(QLThumbnailRepresentation *thumbnail, NSError *error) {
          (void)error;
          dispatch_async(dispatch_get_main_queue(), ^{
            if (!job.accepting) return;
            CGImageRef image = thumbnail.CGImage;
            BOOL fits = image && CGImageGetWidth(image) <= size.width && CGImageGetHeight(image) <= size.height;
            if (fits && [job.source isUnchanged]) [job finish:image failure:nil];
            else [job finish:NULL failure:@"Quick Look couldn't make a preview of this document."];
          });
        }];
      });
    });
  });
  return job;
}

// An asset whose bytes come from `source`, under a scheme of its own so
// AVFoundation asks the source for them rather than opening a path, and
// with QuickTime's references to other files (and anywhere else) forbidden,
// so a movie can't pull in a file the gate never checked.
static AVURLAsset *tb_asset(TBFileSource *source, NSString *name) {
  NSURLComponents *url = [NSURLComponents new];
  url.scheme = @"threadbear-media";
  url.host = @"file";
  url.path = [@"/" stringByAppendingString:name];
  AVURLAsset *asset = [AVURLAsset URLAssetWithURL:url.URL options:@{AVURLAssetReferenceRestrictionsKey : @(AVAssetReferenceRestrictionForbidAll)}];
  [asset.resourceLoader setDelegate:source queue:source.queue];
  return asset;
}

// ---------------------------------------------------------------- placing

// The frame for a slot in GPUI's coordinates (points from the window's top
// left), in the parent's own, which may not be flipped. A film fitted to its
// shape inside the slot, when there's one to fit.
static void tb_media_layout(NSView *view, NSRect slot, CGSize film) {
  NSRect frame = slot;
  if (film.width > 0 && film.height > 0) {
    frame = NSIntegralRect(AVMakeRectWithAspectRatioInsideRect(film, slot));
  }
  NSView *parent = view.superview;
  if (parent && !parent.isFlipped) {
    frame.origin.y = NSHeight(parent.bounds) - frame.origin.y - frame.size.height;
  }
  frame.size.width = MAX(0.0, frame.size.width);
  frame.size.height = MAX(0.0, frame.size.height);
  if (!NSEqualRects(view.frame, frame)) {
    view.frame = frame;
  }
}

// Waits on a press to see whether it's a drag (FileDrag.isDrag): yes once the
// mouse has moved 4 points, no when it's let go first, with that mouse-up
// left in the queue so the view under it still sees the click.
static BOOL tb_is_drag(NSEvent *event) {
  NSWindow *window = event.window;
  if (!window) {
    return NO;
  }
  NSPoint start = event.locationInWindow;
  while (YES) {
    NSEvent *next = [window nextEventMatchingMask:NSEventMaskLeftMouseUp | NSEventMaskLeftMouseDragged untilDate:[NSDate distantFuture] inMode:NSEventTrackingRunLoopMode dequeue:NO];
    if (!next || next.type == NSEventTypeLeftMouseUp) {
      return NO;
    }
    [window nextEventMatchingMask:NSEventMaskLeftMouseDragged];
    if (hypot(next.locationInWindow.x - start.x, next.locationInWindow.y - start.y) >= 4) {
      return YES;
    }
  }
}

// ------------------------------------------------- the bar under a film

static void *TBBarContext = &TBBarContext;
// What the bar shows of its player. The length comes once the film's ready,
// and a film paused on its first frame has no ticks to show it by.
static NSArray<NSString *> *TBBarWatches(void) {
  return @[ @"rate", @"muted", @"volume", @"currentItem.duration" ];
}
static const CGFloat TBBarHeight = 44;
// As narrow as the bar goes under a tall, thin film, if the pane has room.
static const CGFloat TBBarLeast = 320;

static NSString *tb_clock(double seconds) {
  long all = isfinite(seconds) && seconds > 0 ? (long)seconds : 0;
  return all >= 3600 ? [NSString stringWithFormat:@"%ld:%02ld:%02ld", all / 3600, all / 60 % 60, all % 60] : [NSString stringWithFormat:@"%ld:%02ld", all / 60, all % 60];
}

// Where a film and its bar go in a slot (y down): the bar against the film's
// bottom edge, the two together in the middle, so nothing's over the picture.
static void tb_film_and_bar(NSRect slot, CGSize film, NSRect *filmAt, NSRect *barAt) {
  CGFloat bar = MIN(TBBarHeight, NSHeight(slot));
  NSRect room = slot;
  room.size.height -= bar;
  NSRect at = room;
  if (film.width > 0 && film.height > 0 && NSWidth(room) > 0 && NSHeight(room) > 0) {
    at = NSIntegralRect(AVMakeRectWithAspectRatioInsideRect(film, room));
  }
  CGFloat width = MIN(NSWidth(slot), MAX(NSWidth(at), TBBarLeast));
  *filmAt = at;
  *barAt = NSMakeRect(round(NSMidX(at) - width / 2), NSMaxY(at), width, bar);
}

// A thin line with a small round knob.
@interface TBTrackCell : NSSliderCell
@end

@implementation TBTrackCell
- (void)drawBarInside:(NSRect)rect flipped:(BOOL)flipped {
  NSRect track = NSMakeRect(NSMinX(rect), NSMidY(rect) - 2, NSWidth(rect), 4);
  [[NSColor.labelColor colorWithAlphaComponent:0.22] setFill];
  [[NSBezierPath bezierPathWithRoundedRect:track xRadius:2 yRadius:2] fill];
  track.size.width = MAX(0, NSMidX([self knobRectFlipped:flipped]) - NSMinX(track));
  [[NSColor.labelColor colorWithAlphaComponent:self.enabled ? 0.9 : 0.3] setFill];
  [[NSBezierPath bezierPathWithRoundedRect:track xRadius:2 yRadius:2] fill];
}
- (void)drawKnob:(NSRect)knob {
  if (self.enabled) {
    [NSColor.labelColor setFill];
    [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(NSMidX(knob) - 5, NSMidY(knob) - 5, 10, 10)] fill];
  }
}
@end

@interface TBTrack : NSSlider
// Told as a press on it starts and ends.
@property(nonatomic, copy) void (^held)(BOOL down);
@end

@implementation TBTrack
+ (Class)cellClass {
  return TBTrackCell.class;
}
- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  return YES;
}
// Returns once the mouse is let go.
- (void)mouseDown:(NSEvent *)event {
  if (self.enabled && self.held) {
    self.held(YES);
  }
  [super mouseDown:event];
  if (self.enabled && self.held) {
    self.held(NO);
  }
}
@end

@interface TBBarButton : NSButton
@end

@implementation TBBarButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  return YES;
}
@end

// Play, the time, a track to move through it, sound, captions if it has any,
// and speed. Drawn by AppKit and told the time by the player, so a playing
// film never has GPUI draw the window again. Beside the player in the
// window's view, and placed, hidden and closed with it.
@interface TBFilmBar : NSView
@property(nonatomic, weak) AVPlayerView *film;
@property(nonatomic, strong) AVPlayer *player;
@property(nonatomic, strong) id ticks;
@property(nonatomic, strong) TBBarButton *play, *mute, *captions, *speed;
@property(nonatomic, strong) NSTextField *now, *length;
@property(nonatomic, strong) TBTrack *track, *volume;
@property(nonatomic, strong) AVMediaSelectionGroup *lines;
@property(nonatomic) float rate;
// Held down on the track, and whether it was playing when that began.
@property(nonatomic) BOOL scrubbing, resumes;
// One seek runs at a time; the latest asked for meanwhile goes next.
@property(nonatomic) BOOL seeking;
@property(nonatomic) CMTime next;
@end

@implementation TBFilmBar

- (instancetype)initWithFilm:(AVPlayerView *)film player:(AVPlayer *)player asset:(AVAsset *)asset {
  if (!(self = [super initWithFrame:NSZeroRect])) {
    return nil;
  }
  _film = film;
  _player = player;
  _rate = 1;
  _next = kCMTimeInvalid;
  self.autoresizingMask = NSViewNotSizable;
  _play = [self buttonNamed:@"Play" action:@selector(toggle)];
  _mute = [self buttonNamed:@"Mute" action:@selector(toggleMute)];
  _captions = [self buttonNamed:@"Captions" action:@selector(pickCaptions)];
  _captions.image = [self symbol:@"captions.bubble" named:@"Captions"];
  _captions.hidden = YES;
  _speed = [self buttonNamed:@"Speed" action:@selector(pickSpeed)];
  _speed.imagePosition = NSNoImage;
  _speed.font = [NSFont monospacedDigitSystemFontOfSize:12 weight:NSFontWeightMedium];
  _now = [self label:NSTextAlignmentRight];
  _length = [self label:NSTextAlignmentLeft];
  _track = [self trackNamed:@"Move through the video" action:@selector(moved)];
  _volume = [self trackNamed:@"Volume" action:@selector(volumeMoved)];
  __weak TBFilmBar *weakSelf = self;
  _track.held = ^(BOOL down) {
    [weakSelf hold:down];
  };
  for (NSString *key in TBBarWatches()) {
    [player addObserver:self forKeyPath:key options:0 context:TBBarContext];
  }
  _ticks = [player addPeriodicTimeObserverForInterval:CMTimeMake(1, 30)
                                                queue:dispatch_get_main_queue()
                                           usingBlock:^(CMTime time) {
                                             [weakSelf showTime];
                                           }];
  [asset loadValuesAsynchronouslyForKeys:@[ @"availableMediaCharacteristicsWithMediaSelectionOptions", @"duration" ]
                       completionHandler:^{
                         AVMediaSelectionGroup *lines = [asset mediaSelectionGroupForMediaCharacteristic:AVMediaCharacteristicLegible];
                         dispatch_async(dispatch_get_main_queue(), ^{
                           TBFilmBar *me = weakSelf;
                           me.lines = lines;
                           me.captions.hidden = lines.options.count == 0;
                           me.needsLayout = YES;
                           [me show];
                         });
                       }];
  [self show];
  return self;
}

- (TBBarButton *)buttonNamed:(NSString *)name action:(SEL)action {
  TBBarButton *button = [[TBBarButton alloc] initWithFrame:NSZeroRect];
  button.bordered = NO;
  button.imagePosition = NSImageOnly;
  button.contentTintColor = NSColor.labelColor;
  button.title = @"";
  button.toolTip = name;
  button.accessibilityLabel = name;
  button.target = self;
  button.action = action;
  [self addSubview:button];
  return button;
}

- (TBTrack *)trackNamed:(NSString *)name action:(SEL)action {
  TBTrack *track = [[TBTrack alloc] initWithFrame:NSZeroRect];
  track.minValue = 0;
  track.maxValue = 1;
  track.continuous = YES;
  track.toolTip = name;
  track.accessibilityLabel = name;
  track.target = self;
  track.action = action;
  [self addSubview:track];
  return track;
}

- (NSTextField *)label:(NSTextAlignment)alignment {
  NSTextField *label = [NSTextField labelWithString:@"0:00"];
  label.font = [NSFont monospacedDigitSystemFontOfSize:12 weight:NSFontWeightRegular];
  label.textColor = NSColor.secondaryLabelColor;
  label.alignment = alignment;
  [self addSubview:label];
  return label;
}

- (NSImage *)symbol:(NSString *)symbol named:(NSString *)name {
  NSImage *image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:name];
  return [image imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:15 weight:NSFontWeightMedium]];
}

- (BOOL)isFlipped {
  return YES;
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  return YES;
}

// A press between the controls stops here, not in the window under it.
- (void)mouseDown:(NSEvent *)event {
}

// The least needed goes first as it narrows: the volume's track (Mute
// stays), the length, the time, then the speed.
- (void)layout {
  [super layout];
  CGFloat width = NSWidth(self.bounds), mid = NSHeight(self.bounds) / 2, left = 8, right = width - 8;
  self.volume.hidden = width < 480;
  self.length.hidden = width < 300;
  self.now.hidden = width < 240;
  self.speed.hidden = width < 180;
  self.play.frame = NSMakeRect(left, mid - 14, 28, 28);
  left += 34;
  CGFloat clock = self.duration >= 3600 ? 56 : 40;
  if (!self.now.hidden) {
    self.now.frame = NSMakeRect(left, mid - 8, clock, 16);
    left += clock + 6;
  }
  if (!self.speed.hidden) {
    self.speed.frame = NSMakeRect(right - 42, mid - 14, 42, 28);
    right -= 46;
  }
  if (!self.captions.hidden) {
    self.captions.frame = NSMakeRect(right - 28, mid - 14, 28, 28);
    right -= 32;
  }
  if (!self.volume.hidden) {
    self.volume.frame = NSMakeRect(right - 70, mid - 10, 70, 20);
    right -= 74;
  }
  self.mute.frame = NSMakeRect(right - 28, mid - 14, 28, 28);
  right -= 32;
  if (!self.length.hidden) {
    self.length.frame = NSMakeRect(right - clock, mid - 8, clock, 16);
    right -= clock + 6;
  }
  self.track.frame = NSMakeRect(left, mid - 10, MAX(0, right - left), 20);
}

- (double)duration {
  double seconds = CMTimeGetSeconds(self.player.currentItem.duration);
  return isfinite(seconds) && seconds > 0 ? seconds : 0;
}

- (void)showTime {
  // While it's being moved, the track is where the hand is.
  if (self.scrubbing || self.seeking) {
    return;
  }
  double duration = self.duration, now = CMTimeGetSeconds(self.player.currentTime);
  self.track.enabled = duration > 0;
  self.track.doubleValue = duration > 0 && isfinite(now) ? now / duration : 0;
  self.now.stringValue = tb_clock(now);
}

- (void)show {
  BOOL playing = self.player.rate != 0 || (self.scrubbing && self.resumes);
  [self name:self.play as:playing ? @"Pause" : @"Play" symbol:playing ? @"pause.fill" : @"play.fill"];
  BOOL silent = self.player.muted || self.player.volume == 0;
  [self name:self.mute as:silent ? @"Unmute" : @"Mute" symbol:silent ? @"speaker.slash.fill" : @"speaker.wave.2.fill"];
  self.volume.doubleValue = self.player.muted ? 0 : self.player.volume;
  self.speed.title = [NSString stringWithFormat:@"%g×", self.rate];
  self.speed.accessibilityValue = self.speed.title;
  self.length.stringValue = tb_clock(self.duration);
  self.needsLayout = YES;
  [self showTime];
}

- (void)name:(NSButton *)button as:(NSString *)name symbol:(NSString *)symbol {
  // By its symbol, not its image: a new NSButton already has a blank one.
  if (![button.identifier isEqualToString:symbol]) {
    button.identifier = symbol;
    button.image = [self symbol:symbol named:name];
    button.toolTip = name;
    button.accessibilityLabel = name;
  }
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
  if (context != TBBarContext) {
    [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
    return;
  }
  __weak TBFilmBar *weakSelf = self;
  dispatch_async(dispatch_get_main_queue(), ^{
    [weakSelf show];
  });
}

// Space goes to the film after a press in the bar, not the message box.
- (void)focusFilm {
  [self.film.window makeFirstResponder:self.film];
}

- (void)start {
  double duration = self.duration;
  if (duration > 0 && CMTimeGetSeconds(self.player.currentTime) >= duration - 0.05) {
    [self seek:kCMTimeZero];
  }
  self.player.rate = self.rate;
}

- (void)toggle {
  [self focusFilm];
  if (self.player.rate != 0) {
    [self.player pause];
  } else {
    [self start];
  }
}

- (void)toggleMute {
  [self focusFilm];
  BOOL silent = self.player.muted || self.player.volume == 0;
  self.player.muted = !silent;
  if (silent && self.player.volume == 0) {
    self.player.volume = 1;
  }
}

- (void)volumeMoved {
  self.player.volume = self.volume.floatValue;
  self.player.muted = self.volume.floatValue == 0;
}

- (void)hold:(BOOL)down {
  if (down) {
    self.resumes = self.player.rate != 0;
    self.scrubbing = YES;
    [self.player pause];
    return;
  }
  self.scrubbing = NO;
  [self focusFilm];
  // Left at the very end, it stays there rather than starting over.
  if (self.resumes && self.track.doubleValue < 1) {
    self.player.rate = self.rate;
  }
  self.resumes = NO;
  [self show];
}

- (void)moved {
  double to = self.track.doubleValue * self.duration;
  self.now.stringValue = tb_clock(to);
  [self seek:CMTimeMakeWithSeconds(to, 600)];
}

- (void)seek:(CMTime)to {
  if (self.seeking) {
    self.next = to;
    return;
  }
  self.seeking = YES;
  __weak TBFilmBar *weakSelf = self;
  [self.player seekToTime:to
          toleranceBefore:kCMTimeZero
           toleranceAfter:kCMTimeZero
        completionHandler:^(BOOL finished) {
          dispatch_async(dispatch_get_main_queue(), ^{
            TBFilmBar *me = weakSelf;
            if (!me) {
              return;
            }
            me.seeking = NO;
            CMTime next = me.next;
            me.next = kCMTimeInvalid;
            if (CMTIME_IS_VALID(next)) {
              [me seek:next];
            } else {
              [me showTime];
            }
          });
        }];
}

// An arrow key: a frame while it's paused, five seconds while it plays.
- (void)step:(int)way {
  if (self.player.rate == 0) {
    [self.player.currentItem stepByCount:way];
    [self showTime];
    return;
  }
  double to = CMTimeGetSeconds(self.player.currentTime) + 5 * way;
  [self seek:CMTimeMakeWithSeconds(MIN(MAX(to, 0), self.duration), 600)];
}

- (void)openMenu:(NSMenu *)menu from:(NSButton *)button {
  [menu popUpMenuPositioningItem:nil atLocation:NSMakePoint(0, NSHeight(button.bounds) + 4) inView:button];
  [self focusFilm];
}

- (NSMenuItem *)add:(NSString *)title to:(NSMenu *)menu action:(SEL)action object:(id)object on:(BOOL)on {
  NSMenuItem *item = [menu addItemWithTitle:title action:action keyEquivalent:@""];
  item.target = self;
  item.representedObject = object;
  item.state = on ? NSControlStateValueOn : NSControlStateValueOff;
  return item;
}

- (void)pickSpeed {
  NSMenu *menu = [NSMenu new];
  for (NSNumber *rate in @[ @0.5, @1, @1.25, @1.5, @2 ]) {
    [self add:[NSString stringWithFormat:@"%g×", rate.floatValue] to:menu action:@selector(speedPicked:) object:rate on:rate.floatValue == self.rate];
  }
  [self openMenu:menu from:self.speed];
}

// Setting a player's rate starts it, so a paused one only remembers it.
- (void)speedPicked:(NSMenuItem *)item {
  self.rate = [item.representedObject floatValue];
  if (self.player.rate != 0) {
    self.player.rate = self.rate;
  }
  [self show];
}

- (void)pickCaptions {
  AVPlayerItem *film = self.player.currentItem;
  AVMediaSelectionOption *chosen = [film.currentMediaSelection selectedMediaOptionInMediaSelectionGroup:self.lines];
  NSMenu *menu = [NSMenu new];
  [self add:@"Off" to:menu action:@selector(captionsPicked:) object:nil on:chosen == nil];
  for (AVMediaSelectionOption *option in self.lines.options) {
    [self add:option.displayName to:menu action:@selector(captionsPicked:) object:option on:[option isEqual:chosen]];
  }
  [self openMenu:menu from:self.captions];
}

- (void)captionsPicked:(NSMenuItem *)item {
  [self.player.currentItem selectMediaOption:item.representedObject inMediaSelectionGroup:self.lines];
}

// Before the player lets go of its film. Safe to call twice.
- (void)close {
  if (self.player) {
    [self.player removeTimeObserver:self.ticks];
    for (NSString *key in TBBarWatches()) {
      [self.player removeObserver:self forKeyPath:key context:TBBarContext];
    }
    self.ticks = nil;
    self.player = nil;
  }
  [self removeFromSuperview];
}

- (void)dealloc {
  [self close];
}

@end

// ---------------------------------------------------------------- the player

static void *TBStatusContext = &TBStatusContext;

@interface TBPlayerView : AVPlayerView <NSDraggingSource>
@property(nonatomic) int kind;
@property(nonatomic) NSRect slot;
@property(nonatomic) CGSize filmSize;
@property(nonatomic, strong) AVPlayerLooper *looper;
@property(nonatomic, strong) TBFileSource *source;
@property(nonatomic, strong) AVURLAsset *asset;
// The real file's path, for the name of a copy dragged out.
@property(nonatomic, copy) NSString *path;
// What's being watched for a failure: the pane's item, or the looper.
@property(nonatomic, strong) NSObject *watched;
@property(nonatomic, copy) NSString *failure;
@property(nonatomic) BOOL passingClick;
// The controls under a film in the pane (TBFilmBar).
@property(nonatomic, strong) TBFilmBar *bar;
@end

@implementation TBPlayerView

// Clicks count while Threadbear isn't the app in front, as in the Swift app.
- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  return YES;
}

// In the review window, never the window's first responder, so the arrow
// keys keep stepping through the shots after a click on its controls, not
// scrubbing (ReviewVideo.Player). In the pane, Space plays and pauses.
- (BOOL)acceptsFirstResponder {
  return tb_in_pane(self.kind) ? [super acceptsFirstResponder] : NO;
}

- (NSView *)hitTest:(NSPoint)point {
  if (self.hidden) {
    return nil;
  }
  // Among them all, a click is the cell's: GPUI's view under this one
  // enlarges it, as the Swift grid's overlay does.
  if (self.kind == TBCellVideo) {
    return nil;
  }
  // The whole picture is a film's own in the pane: nothing's over it.
  if (self.bar) {
    return NSPointInRect(point, self.frame) ? self : nil;
  }
  NSView *inner = [super hitTest:point];
  if (!tb_in_pane(self.kind) || !inner || NSApp.currentEvent.type != NSEventTypeLeftMouseDown) {
    return inner;
  }
  // A left press on the picture itself is taken here, to be a drag or a
  // click; the controls are smaller panels over it (the play bar, the
  // volume), left to the player (FilePreviewView.pressTarget).
  NSRect frame = [inner convertRect:inner.bounds toView:self];
  return frame.size.width >= self.bounds.size.width - 1 && frame.size.height >= self.bounds.size.height - 1 ? self : inner;
}

- (void)mouseDown:(NSEvent *)event {
  // The click handed on below came back up the responders: on up to the
  // window's view, rather than down again, which would loop (THREADBEAR-N).
  if (self.passingClick) {
    [super mouseDown:event];
    return;
  }
  if (tb_in_pane(self.kind) && self.path && tb_is_drag(event)) {
    [self dragFile:event];
    return;
  }
  if (self.bar) {
    [self.bar toggle];
    return;
  }
  NSPoint point = [self.superview convertPoint:event.locationInWindow fromView:nil];
  NSView *target = [super hitTest:point] ?: self;
  self.passingClick = YES;
  [target mouseDown:event];
  self.passingClick = NO;
}

- (void)keyDown:(NSEvent *)event {
  NSString *key = event.charactersIgnoringModifiers;
  BOOL plain = !(event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption));
  unichar code = key.length == 1 ? [key characterAtIndex:0] : 0;
  if (self.bar && plain && code == ' ') {
    if (!event.isARepeat) {
      [self.bar toggle];
    }
  } else if (self.bar && plain && (code == NSLeftArrowFunctionKey || code == NSRightArrowFunctionKey)) {
    [self.bar step:code == NSLeftArrowFunctionKey ? -1 : 1];
  } else {
    [super keyDown:event];
  }
}

- (void)setHidden:(BOOL)hidden {
  [super setHidden:hidden];
  self.bar.hidden = hidden;
}

// The film dragged out as a file, to drop on X or the Finder (Mike wanted to
// post a clip without opening the panel first, 29 Oct). What's handed over
// is a private copy of the very file that's playing, made from the one held
// open, never its path: whatever it's dropped on reads the path later, by
// when a link or another file could be in its place (Codex's second review,
// 12 Nov). A file written to since it was checked isn't handed on. Copy only.
- (void)dragFile:(NSEvent *)event {
  NSString *copy = [self.source snapshotNamed:self.path.lastPathComponent];
  if (!copy) {
    NSBeep();
    return;
  }
  NSURL *file = [NSURL fileURLWithPath:copy isDirectory:NO];
  NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:file];
  NSString *symbol = self.kind == TBPaneAudio ? @"waveform" : @"film";
  NSImage *image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil] ?: [NSImage new];
  NSImageSymbolConfiguration *config = [NSImageSymbolConfiguration configurationWithPointSize:36 weight:NSFontWeightRegular];
  image = [image imageWithSymbolConfiguration:config] ?: image;
  NSSize size = image.size;
  NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
  [item setDraggingFrame:NSMakeRect(point.x - size.width / 2, point.y - size.height / 2, size.width, size.height) contents:image];
  [self beginDraggingSessionWithItems:@[ item ] event:event source:self];
}

- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
  return NSDragOperationCopy;
}

// The film's shape, once its track says: the pane's player is that shape in
// the middle of its slot. It fills the slot until then.
- (void)loadFilmSize {
  AVURLAsset *asset = self.asset;
  __weak TBPlayerView *weakSelf = self;
  [asset loadValuesAsynchronouslyForKeys:@[ @"tracks" ]
                       completionHandler:^{
                         AVAssetTrack *track = [asset tracksWithMediaType:AVMediaTypeVideo].firstObject;
                         if (!track) {
                           return;
                         }
                         [track loadValuesAsynchronouslyForKeys:@[ @"naturalSize", @"preferredTransform" ]
                                              completionHandler:^{
                                                CGSize shown = CGSizeApplyAffineTransform(track.naturalSize, track.preferredTransform);
                                                dispatch_async(dispatch_get_main_queue(), ^{
                                                  TBPlayerView *me = weakSelf;
                                                  if (!me || shown.width == 0 || shown.height == 0) {
                                                    return;
                                                  }
                                                  me.filmSize = CGSizeMake(fabs(shown.width), fabs(shown.height));
                                                  [me layoutInSlot];
                                                });
                                              }];
                       }];
}

- (void)layoutInSlot {
  if (self.kind == TBPaneAudio) {
    // A sound file has no picture: its controls are a bar across the middle
    // of the pane, as wide as reads well.
    NSRect slot = self.slot;
    CGFloat width = MIN(NSWidth(slot) - 32, 560);
    CGFloat height = MIN(NSHeight(slot), 44);
    NSRect bar = NSMakeRect(NSMidX(slot) - width / 2, NSMidY(slot) - height / 2, MAX(width, 0), height);
    tb_media_layout(self, NSIntegralRect(bar), CGSizeZero);
    return;
  }
  if (self.bar) {
    NSRect film, bar;
    tb_film_and_bar(self.slot, self.filmSize, &film, &bar);
    tb_media_layout(self, film, CGSizeZero);
    tb_media_layout(self.bar, bar, CGSizeZero);
    return;
  }
  tb_media_layout(self, self.slot, CGSizeZero);
}

// A film AVFoundation can't play says why in its place (media_view.rs reads
// `failure`), rather than leaving a player that never starts.
- (void)watchForFailure:(NSObject *)object {
  self.watched = object;
  [object addObserver:self forKeyPath:@"status" options:NSKeyValueObservingOptionInitial | NSKeyValueObservingOptionNew context:TBStatusContext];
}

- (void)stopWatching {
  if (self.watched) {
    [self.watched removeObserver:self forKeyPath:@"status" context:TBStatusContext];
    self.watched = nil;
  }
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
  if (context != TBStatusContext) {
    [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
    return;
  }
  NSError *error = nil;
  if ([object isKindOfClass:[AVPlayerItem class]] && ((AVPlayerItem *)object).status == AVPlayerItemStatusFailed) {
    error = ((AVPlayerItem *)object).error;
  } else if ([object isKindOfClass:[AVPlayerLooper class]] && ((AVPlayerLooper *)object).status == AVPlayerLooperStatusFailed) {
    error = ((AVPlayerLooper *)object).error;
  } else {
    return;
  }
  NSString *why = error.localizedFailureReason ?: error.localizedDescription ?: @"it isn't a film it can read";
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self.failure) {
      return;
    }
    self.failure = why;
    [self.player pause];
    tb_media_said_changed();
  });
}

@end

// ---------------------------------------------------------------- the PDF

// A PDF's links never reach the system from here: PDFKit's own handling
// hands a clicked link to NSWorkspace, which would open a file link to a
// program or a script with no question. Every link and action that leaves
// the document goes to the open gate instead (tb_media_said_link); moving
// within it stays PDFKit's.

// Hands a link to the gate, with the PDF's folder for a relative one.
static void tb_send_link(NSURL *url, NSString *base) {
  if (url.absoluteString.length) {
    tb_media_said_link(url.absoluteString.UTF8String, base.fileSystemRepresentation);
  }
}

// The PDF view's delegate, an object of its own: a PDFView that's its own
// delegate loops forever, as PDFView passes some of its own calls on to it.
@interface TBDocumentLinks : NSObject <PDFViewDelegate>
@property(nonatomic, copy) NSString *base;
@end

@implementation TBDocumentLinks

// A link annotation's URL, which PDFKit would otherwise give NSWorkspace.
- (void)PDFViewWillClickOnLink:(PDFView *)sender withURL:(NSURL *)url {
  tb_send_link(url, self.base);
}

// A link to another PDF file.
- (void)PDFViewOpenPDF:(PDFView *)sender forRemoteGoToAction:(PDFActionRemoteGoTo *)action {
  tb_send_link(action.URL, self.base);
}

// The right-click menu's Open Link, put through here (tb_safe_menu).
- (void)openLinkThroughGate:(NSMenuItem *)item {
  if ([item.representedObject isKindOfClass:[NSURL class]]) {
    tb_send_link(item.representedObject, self.base);
  }
}

@end

// What a PDF's right-click menu may keep: what copies, zooms, lays out or
// moves within the document. PDFKit's own Open Link and Open With items hand
// the link to NSWorkspace themselves (`openRepresentedLink:`, and
// `openURLs:withApplicationAtURL:` for Open With), never through the
// delegate or performAction: (Codex's second review, 12 Nov), so a file
// link to a program would run from the menu with no question.
static NSSet<NSString *> *tb_safe_actions(void) {
  static NSSet<NSString *> *safe;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    safe = [NSSet setWithArray:@[
      @"copy:", @"copyLink:", @"selectAll:", @"zoomIn:", @"zoomOut:", @"_setAutoSize:", @"_setActualSize:", @"_setSinglePage:", @"_setSinglePageScrolling:",
      @"_setDoublePage:", @"_setDoublePageScrolling:", @"goToNextPage:", @"goToPreviousPage:", @"goToFirstPage:", @"goToLastPage:"
    ]];
  });
  return safe;
}

// A PDF's right-click menu, made safe in place: an item that opens a link
// (one with the link as its object and "open" in its action) goes to the
// open gate instead, through `links`; a submenu of them (Open With, which
// names an app the gate wouldn't use) goes; anything else not known to be
// safe goes, so an item a later PDFKit adds can't open something either.
// Only what's left of a submenu stays, and no separators doubled or at
// the ends. The menu's plug-ins and services are turned off.
static void tb_safe_menu_at(NSMenu *menu, TBDocumentLinks *links, int depth) {
  menu.allowsContextMenuPlugIns = NO;
  for (NSMenuItem *item in [menu.itemArray copy]) {
    if (item.isSeparatorItem) {
      continue;
    }
    if (item.submenu) {
      tb_safe_menu_at(item.submenu, links, depth + 1);
      BOOL left = NO;
      for (NSMenuItem *inner in item.submenu.itemArray) {
        left = left || !inner.isSeparatorItem;
      }
      // Open With goes whole: every item in it opens with an app.
      BOOL opensWith = [item.title.lowercaseString containsString:@"open"];
      if (!left || opensWith) {
        [menu removeItem:item];
      }
      continue;
    }
    NSString *action = item.action ? NSStringFromSelector(item.action) : @"";
    if (item.target == links && item.action == @selector(openLinkThroughGate:)) {
      continue;
    }
    if ([tb_safe_actions() containsObject:action]) {
      continue;
    }
    BOOL opensLink = [item.representedObject isKindOfClass:[NSURL class]] && [action.lowercaseString containsString:@"open"];
    if (opensLink && depth == 0) {
      item.target = links;
      item.action = @selector(openLinkThroughGate:);
      continue;
    }
    [menu removeItem:item];
  }
  // Separators: none first, last or two together.
  BOOL lastWasSeparator = YES;
  for (NSMenuItem *item in [menu.itemArray copy]) {
    if (item.isSeparatorItem && lastWasSeparator) {
      [menu removeItem:item];
      continue;
    }
    lastWasSeparator = item.isSeparatorItem;
  }
  if (menu.itemArray.lastObject.isSeparatorItem) {
    [menu removeItem:menu.itemArray.lastObject];
  }
}

static void tb_safe_menu(NSMenu *menu, TBDocumentLinks *links) {
  if (menu) {
    tb_safe_menu_at(menu, links, 0);
  }
}

@interface TBDocumentView : PDFView
// Held here, as a view's delegate isn't kept by it.
@property(nonatomic, strong) TBDocumentLinks *links;
// Its bytes are still being read (tb_media_open): hidden until they're in,
// with the pane's spinner under it.
@property(nonatomic) BOOL loading;
// Whether it's to show once it's read, as tb_media_set_hidden last said.
@property(nonatomic) BOOL wantsHidden;
// Why it couldn't be shown, once that's known.
@property(nonatomic, copy) NSString *failure;
@end

@implementation TBDocumentView

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  return YES;
}

// Where a link's URL is, in an annotation that has one: a web or file link,
// or a link to another PDF file.
static NSURL *tb_link_of(PDFAnnotation *annotation) {
  if (annotation.URL) {
    return annotation.URL;
  }
  if ([annotation.action isKindOfClass:[PDFActionURL class]]) {
    return ((PDFActionURL *)annotation.action).URL;
  }
  if ([annotation.action isKindOfClass:[PDFActionRemoteGoTo class]]) {
    return ((PDFActionRemoteGoTo *)annotation.action).URL;
  }
  return nil;
}

// The link under a point in this view, if there's one.
- (NSURL *)linkAt:(NSPoint)inView {
  PDFPage *page = [self pageForPoint:inView nearest:NO];
  return page ? tb_link_of([page annotationAtPoint:[self convertPoint:inView toPage:page]]) : nil;
}

// A press on a link is this view's own, never PDFKit's inner views' (which
// would hand it to NSWorkspace): the release sends it to the gate. A right
// click is this view's too, so the menu it opens is made safe as it opens
// (willOpenMenu:withEvent:), with whatever AppKit adds to it by then.
- (NSView *)hitTest:(NSPoint)point {
  if (self.hidden) {
    return nil;
  }
  NSEventType type = NSApp.currentEvent.type;
  if (type == NSEventTypeRightMouseDown && NSPointInRect(point, self.frame)) {
    return self;
  }
  if ((type == NSEventTypeLeftMouseDown || type == NSEventTypeLeftMouseUp) && NSPointInRect(point, self.frame) && [self linkAt:[self convertPoint:point fromView:self.superview]]) {
    return self;
  }
  return [super hitTest:point];
}

- (void)mouseDown:(NSEvent *)event {
  if ([self linkAt:[self convertPoint:event.locationInWindow fromView:nil]]) {
    return;
  }
  [super mouseDown:event];
}

- (void)mouseUp:(NSEvent *)event {
  NSURL *link = [self linkAt:[self convertPoint:event.locationInWindow fromView:nil]];
  if (link) {
    tb_send_link(link, self.links.base);
    return;
  }
  [super mouseUp:event];
}

// The right-click menu, through tb_safe_menu: PDFKit's inner views ask this
// for theirs too.
- (NSMenu *)menuForEvent:(NSEvent *)event {
  NSMenu *menu = [super menuForEvent:event];
  tb_safe_menu(menu, self.links);
  return menu;
}

// And again as it opens, for what AppKit has added since.
- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
  tb_safe_menu(menu, self.links);
  [super willOpenMenu:menu withEvent:event];
}

// Any action an annotation runs: within the document it's PDFKit's (going
// to a page, the named page moves, clearing a form); a web or file link goes
// to the gate; anything else does nothing.
- (void)performAction:(PDFAction *)action {
  if ([action isKindOfClass:[PDFActionGoTo class]] || [action isKindOfClass:[PDFActionNamed class]] || [action isKindOfClass:[PDFActionResetForm class]]) {
    [super performAction:action];
  } else if ([action isKindOfClass:[PDFActionURL class]]) {
    tb_send_link(((PDFActionURL *)action).URL, self.links.base);
  } else if ([action isKindOfClass:[PDFActionRemoteGoTo class]]) {
    tb_send_link(((PDFActionRemoteGoTo *)action).URL, self.links.base);
  }
}

@end

// All of a file's bytes from its open descriptor, or nil if it's too big or
// can't be read.
static NSData *tb_read_all(int fd, long long length) {
  if (length < 0 || length > TBDocumentLimit) {
    return nil;
  }
  NSMutableData *bytes = [NSMutableData dataWithLength:(NSUInteger)length];
  long long at = 0;
  while (at < length) {
    ssize_t got = pread(fd, (char *)bytes.mutableBytes + at, (size_t)(length - at), at);
    if (got <= 0) {
      return nil;
    }
    at += got;
  }
  return bytes;
}

// A thumbnail has no document actions, links, services or Open button.
@interface TBQuickLookView : NSImageView
@property(nonatomic) BOOL loading;
@property(nonatomic) BOOL wantsHidden;
@property(nonatomic, copy) NSString *failure;
@property(nonatomic, strong) TBQuickLookThumbnail *thumbnail;
@end

@implementation TBQuickLookView
- (void)dealloc { [_thumbnail cancel]; }
@end

static TBQuickLookView *tb_quicklook(int fd, long long length, NSString *file) {
  TBQuickLookView *view = [[TBQuickLookView alloc] initWithFrame:NSZeroRect];
  view.imageScaling = NSImageScaleProportionallyUpOrDown;
  view.loading = YES; view.wantsHidden = YES;
  __weak TBQuickLookView *weakView = view;
  TBFileSource *source = [[TBFileSource alloc] initWithDescriptor:fd length:length path:file];
  view.thumbnail = tb_quicklook_thumbnail(source, file.lastPathComponent, TBDocumentLimit, CGSizeMake(1600,1200), 0, ^(CGImageRef image, NSString *failure) {
    TBQuickLookView *current = weakView;
    if (!current || !current.loading) return;
    current.loading = NO; current.thumbnail = nil;
    if (image) {
      current.image = [[NSImage alloc] initWithCGImage:image size:NSZeroSize];
      current.hidden = current.wantsHidden;
    } else { current.failure = failure; }
    tb_media_said_changed();
  });
  return view;
}

// ---------------------------------------------------------------- the calls

// A view for the checked file open as `fd` (`length` bytes, at the real
// `path`) in `nativeParent` (a window's view), hidden until it's placed, or
// NULL if it can't be read as one. Owns `fd` from here, made or not. The
// caller owns the view and gives it back to tb_media_close. `muted` and
// `volume` are a review clip's, kept from the one shown before so clips
// compared by ear play at the same level; the pane's film always starts with
// its sound.
void *tb_media_open(void *nativeParent, int fd, long long length, const char *path, int kind, bool muted, float volume) {
  NSView *parent = (__bridge NSView *)nativeParent;
  NSString *file = path ? [NSString stringWithUTF8String:path] : nil;
  if (!parent || !file || fd < 0) {
    if (fd >= 0) {
      close(fd);
    }
    return NULL;
  }
  NSView *view = nil;
  if (kind == TBPaneQuickLook) {
    view = tb_quicklook(fd, length, file);
  } else if (kind == TBPaneDocument) {
    TBDocumentView *pdf = [[TBDocumentView alloc] initWithFrame:NSZeroRect];
    pdf.links = [TBDocumentLinks new];
    pdf.links.base = file.stringByDeletingLastPathComponent;
    pdf.delegate = pdf.links;
    pdf.autoScales = YES;
    pdf.displayMode = kPDFDisplaySinglePageContinuous;
    pdf.loading = YES;
    pdf.wantsHidden = YES;
    // Read off the main thread: a big PDF on a slow disk would hold the
    // whole app while it's read (Codex's second review, 12 Nov). The view is
    // given it back on the main thread, if it's still up by then.
    __weak TBDocumentView *weakPdf = pdf;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      NSData *bytes = tb_read_all(fd, length);
      close(fd);
      dispatch_async(dispatch_get_main_queue(), ^{
        TBDocumentView *me = weakPdf;
        if (!me || !me.loading) {
          return;
        }
        PDFDocument *document = bytes ? [[PDFDocument alloc] initWithData:bytes] : nil;
        me.loading = NO;
        if (document) {
          me.document = document;
          me.hidden = me.wantsHidden;
        } else {
          me.failure = length > TBDocumentLimit ? @"it's over 256 MB, too big to show here." : @"it isn't a PDF it can read.";
        }
        tb_media_said_changed();
      });
    });
    view = pdf;
  } else {
    TBFileSource *source = [[TBFileSource alloc] initWithDescriptor:fd length:length path:file];
    TBPlayerView *player = [[TBPlayerView alloc] initWithFrame:NSZeroRect];
    player.kind = kind;
    player.path = file;
    player.source = source;
    player.asset = tb_asset(source, file.lastPathComponent);
    player.videoGravity = AVLayerVideoGravityResizeAspect;
    player.controlsStyle = kind == TBCellVideo || kind == TBPaneVideo ? AVPlayerViewControlsStyleNone : kind == TBPaneAudio ? AVPlayerViewControlsStyleInline : AVPlayerViewControlsStyleFloating;
    // Live Text over a paused frame would take the press too.
    if (@available(macOS 13.0, *)) {
      player.allowsVideoFrameAnalysis = NO;
    }
    if (kind == TBPaneAudio) {
      // No picture, so none of the player's black behind the controls.
      player.wantsLayer = YES;
      player.layer.backgroundColor = NSColor.clearColor.CGColor;
      // The inline bar's own backing is square: rounded to the pill it holds.
      player.layer.cornerRadius = 22;
      player.layer.masksToBounds = YES;
    }
    if (tb_in_pane(kind)) {
      // Paused on its first frame until its play button, as the Swift pane.
      AVPlayerItem *item = [AVPlayerItem playerItemWithAsset:player.asset];
      player.player = [AVPlayer playerWithPlayerItem:item];
      [player watchForFailure:item];
      if (kind == TBPaneVideo) {
        player.bar = [[TBFilmBar alloc] initWithFilm:player player:player.player asset:player.asset];
      }
    } else {
      AVQueuePlayer *queue = [AVQueuePlayer new];
      queue.muted = muted;
      queue.volume = volume;
      // Looping: it mustn't keep the Mac awake on its own.
      queue.preventsDisplaySleepDuringVideoPlayback = NO;
      player.looper = [AVPlayerLooper playerLooperWithPlayer:queue templateItem:[AVPlayerItem playerItemWithAsset:player.asset]];
      player.player = queue;
      [player watchForFailure:player.looper];
      [queue play];
    }
    [player loadFilmSize];
    view = player;
  }
  view.hidden = YES;
  // GPUI places it every frame it's drawn; AppKit resizing it as well fights that.
  view.autoresizingMask = NSViewNotSizable;
  [parent addSubview:view];
  if ([view isKindOfClass:[TBPlayerView class]] && ((TBPlayerView *)view).bar) {
    [parent addSubview:((TBPlayerView *)view).bar];
  }
  return (__bridge_retained void *)view;
}

void tb_media_place(void *nativeView, double x, double y, double width, double height) {
  NSView *view = (__bridge NSView *)nativeView;
  NSRect slot = NSMakeRect(x, y, width, height);
  if ([view isKindOfClass:[TBPlayerView class]]) {
    TBPlayerView *player = (TBPlayerView *)view;
    player.slot = slot;
    [player layoutInSlot];
  } else if (view) {
    tb_media_layout(view, slot, CGSizeZero);
  }
}

// Hidden while it isn't drawn where it is, or while a menu or a dialog is
// over it. A film hidden for a menu plays on, as it does under a Swift menu.
void tb_media_set_hidden(void *nativeView, bool hidden) {
  NSView *view = (__bridge NSView *)nativeView;
  // A PDF still being read, or that couldn't be, stays hidden whatever.
  if ([view isKindOfClass:[TBDocumentView class]]) {
    TBDocumentView *pdf = (TBDocumentView *)view;
    pdf.wantsHidden = hidden;
    hidden = hidden || pdf.loading || pdf.failure != nil;
  } else if ([view isKindOfClass:[TBQuickLookView class]]) {
    TBQuickLookView *preview = (TBQuickLookView *)view;
    preview.wantsHidden = hidden;
    hidden = hidden || preview.loading || preview.failure != nil;
  }
  if (view.hidden != hidden) {
    view.hidden = hidden;
  }
}

// The bar under a film is light or dark as Threadbear is, which can be set
// apart from the Mac's own look.
void tb_media_set_dark(void *nativeView, bool dark) {
  NSView *view = (__bridge NSView *)nativeView;
  if ([view isKindOfClass:[TBPlayerView class]]) {
    ((TBPlayerView *)view).bar.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
  }
}

// Stops it and takes it out of its window for good, giving back the
// reference tb_media_open handed over. Its file closes once nothing's
// reading it.
void tb_media_close(void *nativeView) {
  NSView *view = (__bridge_transfer NSView *)nativeView;
  if ([view isKindOfClass:[TBPlayerView class]]) {
    TBPlayerView *player = (TBPlayerView *)view;
    [player stopWatching];
    [player.bar close];
    player.bar = nil;
    [player.player pause];
    [player.looper disableLooping];
    player.looper = nil;
    player.player = nil;
  } else if ([view isKindOfClass:[TBDocumentView class]]) {
    TBDocumentView *pdf = (TBDocumentView *)view;
    // A read still under way gives nothing to it when it's done.
    pdf.loading = NO;
    pdf.delegate = nil;
  } else if ([view isKindOfClass:[TBQuickLookView class]]) {
    TBQuickLookView *preview = (TBQuickLookView *)view;
    preview.loading = NO;
    [preview.thumbnail cancel];
    preview.thumbnail = nil;
  }
  [view removeFromSuperview];
}

// The film's play button, for the scripted app. False when it isn't a film.
bool tb_media_play(void *nativeView) {
  NSView *view = (__bridge NSView *)nativeView;
  if (![view isKindOfClass:[TBPlayerView class]]) {
    return false;
  }
  TBPlayerView *player = (TBPlayerView *)view;
  if (player.bar) {
    [player.bar start];
  } else {
    [player.player play];
  }
  return true;
}

// The release tour's clips have a separate pause button in the GPUI card.
bool tb_media_pause(void *nativeView) {
  NSView *view = (__bridge NSView *)nativeView;
  if (![view isKindOfClass:[TBPlayerView class]]) {
    return false;
  }
  [((TBPlayerView *)view).player pause];
  return true;
}

void tb_media_state(void *nativeView, TBMediaState *out) {
  NSView *view = (__bridge NSView *)nativeView;
  *out = (TBMediaState){0};
  if ([view isKindOfClass:[TBPlayerView class]]) {
    TBPlayerView *player = (TBPlayerView *)view;
    out->width = player.filmSize.width;
    out->height = player.filmSize.height;
    out->playing = player.player.rate != 0;
    out->muted = player.player.isMuted;
    out->volume = player.player.volume;
    out->controls = player.bar != nil || player.controlsStyle != AVPlayerViewControlsStyleNone;
    out->looping = player.looper != nil;
    out->failed = player.failure != nil;
  } else if ([view isKindOfClass:[TBDocumentView class]]) {
    TBDocumentView *pdf = (TBDocumentView *)view;
    out->loading = pdf.loading;
    out->failed = pdf.failure != nil;
    out->pages = (int)pdf.document.pageCount;
    PDFPage *first = out->pages > 0 ? [pdf.document pageAtIndex:0] : nil;
    if (first) {
      NSRect bounds = [first boundsForBox:kPDFDisplayBoxMediaBox];
      out->width = bounds.size.width;
      out->height = bounds.size.height;
    }
  } else if ([view isKindOfClass:[TBQuickLookView class]]) {
    TBQuickLookView *preview = (TBQuickLookView *)view;
    out->loading = preview.loading;
    out->failed = preview.failure != nil;
    out->width = preview.image.size.width;
    out->height = preview.image.size.height;
    out->pages = preview.image ? 1 : 0;
  }
}

// Why a film couldn't play, into `buffer` (cut to fit), or false if it's fine.
bool tb_media_failure(void *nativeView, char *buffer, int capacity) {
  NSView *view = (__bridge NSView *)nativeView;
  NSString *failure = [view isKindOfClass:[TBPlayerView class]] ? ((TBPlayerView *)view).failure : [view isKindOfClass:[TBDocumentView class]] ? ((TBDocumentView *)view).failure : nil;
  if ([view isKindOfClass:[TBQuickLookView class]]) failure = ((TBQuickLookView *)view).failure;
  if (!failure || capacity <= 0) {
    return false;
  }
  strlcpy(buffer, failure.UTF8String ?: "", (size_t)capacity);
  return true;
}

// The scripted app's click on a PDF's first link, as a person's would come:
// a press and a release at the link, through the window, so PDFKit handles
// it as it would a real one. False when there's no PDF or no link.
bool tb_media_click_link(void *nativeView) {
  NSView *view = (__bridge NSView *)nativeView;
  if (![view isKindOfClass:[TBDocumentView class]] || view.hidden || !view.window) {
    return false;
  }
  PDFView *pdf = (PDFView *)view;
  for (NSUInteger i = 0; i < pdf.document.pageCount; i++) {
    PDFPage *page = [pdf.document pageAtIndex:i];
    for (PDFAnnotation *annotation in page.annotations) {
      if (!annotation.URL && !annotation.action) {
        continue;
      }
      [pdf goToPage:page];
      NSRect box = annotation.bounds;
      NSPoint onPage = NSMakePoint(NSMidX(box), NSMidY(box));
      NSPoint inWindow = [pdf convertPoint:[pdf convertPoint:onPage fromPage:page] toView:nil];
      NSInteger number = pdf.window.windowNumber;
      for (NSNumber *type in @[ @(NSEventTypeLeftMouseDown), @(NSEventTypeLeftMouseUp) ]) {
        NSEvent *event = [NSEvent mouseEventWithType:(NSEventType)type.integerValue location:inWindow modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:number context:nil eventNumber:0 clickCount:1 pressure:1];
        [NSApp postEvent:event atStart:NO];
      }
      return true;
    }
  }
  return false;
}

// For media_view.rs's tests: a menu made as PDFKit makes a link's (Open Link,
// Open With, Copy Link, its zoom and page items, and ones it might add),
// put through tb_safe_menu, then each item left written as "title|action"
// a line each into `buffer`; and its Open Link chosen, which should reach
// tb_media_said_link with `link`.
int tb_media_menu_for_tests(const char *link, char *buffer, int capacity) {
  @autoreleasepool {
    NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:link]];
    NSObject *kit = [NSObject new];
    NSMenu *menu = [NSMenu new];
    NSMenuItem * (^add)(NSMenu *, NSString *, NSString *) = ^NSMenuItem *(NSMenu *into, NSString *title, NSString *action) {
      NSMenuItem *item = [into addItemWithTitle:title action:action.length ? NSSelectorFromString(action) : NULL keyEquivalent:@""];
      item.target = kit;
      item.representedObject = url;
      return item;
    };
    add(menu, @"Open Link", @"openRepresentedLink:");
    NSMenuItem *with = add(menu, @"Open With", @"");
    with.submenu = [NSMenu new];
    add(with.submenu, @"Terminal", @"_openWithApplication:");
    add(menu, @"Copy Link", @"copyLink:");
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItem:[NSMenuItem separatorItem]];
    add(menu, @"Search with Google", @"_searchInGoogle:");
    add(menu, @"Something New", @"_somethingNew:");
    NSMenuItem *share = add(menu, @"Share", @"");
    share.submenu = [NSMenu new];
    add(share.submenu, @"Mail", @"_share:");
    add(menu, @"Zoom In", @"zoomIn:");
    [menu addItem:[NSMenuItem separatorItem]];
    TBDocumentLinks *links = [TBDocumentLinks new];
    links.base = @"/tmp";
    tb_safe_menu(menu, links);
    NSMutableString *out = [NSMutableString string];
    for (NSMenuItem *item in menu.itemArray) {
      [out appendFormat:@"%@|%@\n", item.isSeparatorItem ? @"-" : item.title, item.action ? NSStringFromSelector(item.action) : @""];
    }
    strlcpy(buffer, out.UTF8String, (size_t)capacity);
    NSMenuItem *open = [menu itemWithTitle:@"Open Link"];
    if ([open.target respondsToSelector:open.action]) {
      ((void (*)(id, SEL, id))[open.target methodForSelector:open.action])(open.target, open.action, open);
    }
    return (int)menu.numberOfItems;
  }
}

#import <QuickLookThumbnailing/QuickLookThumbnailing.h>
#ifndef TB_VIDEO_WAIT_NS
#define TB_VIDEO_WAIT_NS (5 * NSEC_PER_SEC)
#endif

// Matches core::open_policy::MediaVersion, whose repr(C) anchors this
// decoder to the exact version used as the asset key, including the gap
// between the gate's fstat and this source's initialization.
typedef struct {
  uint64_t device, inode, length;
  int64_t modified, modified_ns, changed, changed_ns;
} TBMediaVersion;

static BOOL tb_hover_version(TBFileSource *source, const TBMediaVersion *expected) {
  if (!expected) return NO;
  struct stat was = source.opened;
  return was.st_dev == expected->device && was.st_ino == expected->inode && was.st_size >= 0 &&
      (uint64_t)was.st_size == expected->length && was.st_mtimespec.tv_sec == expected->modified && was.st_mtimespec.tv_nsec == expected->modified_ns &&
      was.st_ctimespec.tv_sec == expected->changed && was.st_ctimespec.tv_nsec == expected->changed_ns;
}

// The asset loader waits only on its worker. Main-thread delivery and all
// cancellation/snapshot ownership come from the pane's shared job above.
static CGImageRef tb_hover_pdf(TBFileSource *source) {
  NSLock *lock = [NSLock new];
  dispatch_semaphore_t ready = dispatch_semaphore_create(0);
  __block BOOL accepting = YES;
  __block CGImageRef raster = NULL;
  TBQuickLookThumbnail *job = tb_quicklook_thumbnail(source, @"hover.pdf", 16 * 1024 * 1024, CGSizeMake(552,340), TB_QUICKLOOK_WAIT_NS, ^(CGImageRef image, NSString *failure) {
    (void)failure;
    [lock lock]; if (accepting && image) raster = CGImageRetain(image); [lock unlock];
    dispatch_semaphore_signal(ready);
  });
  dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW,TB_QUICKLOOK_WAIT_NS));
  [lock lock]; accepting = NO; CGImageRef image = raster; raster = NULL; [lock unlock];
  [job cancel];
  return image;
}

// A cancelled generator still owns its completion. Keep the descriptor
// source and the asset alive until that callback, then break the cycle.
@interface TBHoverVideo : NSObject
@property(nonatomic, strong) AVAssetImageGenerator *generator;
@property(nonatomic, strong) TBFileSource *source;
@end
@implementation TBHoverVideo
@end

// Called only on the background executor. Owns fd on every path. The path
// is a name for the descriptor, never reopened. The PDF snapshot is the only
// path handed to Quick Look; a video still forbids every external reference.
size_t tb_media_thumbnail(int fd, long long length, const char *name, bool pdf, const TBMediaVersion *expected, unsigned char *out, size_t capacity) {
  @autoreleasepool {
    if (fd < 0) return 0;
    if (!name || !out || capacity == 0 || length < 0) { close(fd); return 0; }
    NSString *file = [NSString stringWithUTF8String:name];
    TBFileSource *source = [[TBFileSource alloc] initWithDescriptor:fd length:length path:file];
    if (!file || !tb_hover_version(source, expected) || ![source isUnchanged] || (pdf && length > 16 * 1024 * 1024)) return 0;
    CGImageRef image = NULL;
    if (pdf) {
      image = tb_hover_pdf(source);
    } else {
      AVURLAsset *asset = tb_asset(source, file.lastPathComponent);
      AVAssetImageGenerator *generator = [AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
      generator.appliesPreferredTrackTransform = YES;
      generator.maximumSize = CGSizeMake(552, 340);
      NSLock *lock = [NSLock new];
      dispatch_semaphore_t ready = dispatch_semaphore_create(0);
      __block BOOL accepting = YES;
      __block CGImageRef frame = NULL;
      // cancelAll is asynchronous. Retain the generator (and its asset) and
      // the descriptor source until the final callback, even after timeout.
      TBHoverVideo *job = [TBHoverVideo new];
      job.generator = generator; job.source = source;
      [generator generateCGImagesAsynchronouslyForTimes:@[[NSValue valueWithCMTime:kCMTimeZero]] completionHandler:^(CMTime requested, CGImageRef result, CMTime actual, AVAssetImageGeneratorResult status, NSError *error) {
        (void)requested; (void)actual; (void)error;
        TBHoverVideo * __attribute__((objc_precise_lifetime)) active = job;
        BOOL unchanged = [active.source isUnchanged];
        [lock lock];
        if (accepting && unchanged && status == AVAssetImageGeneratorSucceeded && result) frame = CGImageRetain(result);
        [lock unlock];
        active.source = nil;
        active.generator = nil;
        dispatch_semaphore_signal(ready);
      }];
      dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, TB_VIDEO_WAIT_NS));
      [lock lock]; accepting = NO; image = frame; frame = NULL; [lock unlock];
      [generator cancelAllCGImageGeneration];
    }
    if (!image) return 0;
    if (CGImageGetWidth(image) > 552 || CGImageGetHeight(image) > 340) { CGImageRelease(image); return 0; }
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithCGImage:image];
    CGImageRelease(image);
    NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    if (!png || png.length > capacity || ![source isUnchanged]) return 0;
    memcpy(out, png.bytes, png.length);
    return png.length;
  }
}
