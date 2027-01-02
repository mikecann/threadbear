// The pane's film and the bar under it (TBFilmBar), with a real player and no
// window on screen. Compiled alone, with the implementation imported.
// The bar must never be over the picture, whatever the film's shape.
#import "../../native/media_views.m"
#include <assert.h>
#include <fcntl.h>

void tb_media_said_link(const char *url, const char *base) { (void)url; (void)base; }
void tb_media_said_changed(void) {}
bool tb_media_snapshot(int fd, const char *name, char *out, int capacity) { (void)fd; (void)name; (void)out; (void)capacity; return false; }
int tb_preview_snapshot(int fd, const char *name, char *out, int capacity, uint64_t limit) { (void)fd; (void)name; (void)out; (void)capacity; (void)limit; return 0; }

static void run_until(const char *what, BOOL (^done)(void)) {
  NSDate *end = [NSDate dateWithTimeIntervalSinceNow:20];
  while (!done()) {
    if (end.timeIntervalSinceNow <= 0) {
      fprintf(stderr, "FAIL: %s\n", what);
      exit(1);
    }
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
  }
}

static void check_layout(NSRect slot, CGSize film) {
  NSRect picture, bar;
  tb_film_and_bar(slot, film, &picture, &bar);
  assert(!NSIntersectsRect(picture, bar));
  assert(NSMinY(bar) == NSMaxY(picture));
  assert(NSContainsRect(NSInsetRect(slot, -1, -1), picture) && NSContainsRect(NSInsetRect(slot, -1, -1), bar));
}

static NSEvent *key(unichar code) {
  NSString *text = [NSString stringWithCharacters:&code length:1];
  return [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil characters:text charactersIgnoringModifiers:text isARepeat:NO keyCode:0];
}

int main(int argc, char **argv) {
  @autoreleasepool {
    assert(argc == 2 && "usage: film_bar <film made by test-media-hover.sh>");
    check_layout(NSMakeRect(300, 40, 900, 760), CGSizeMake(1600, 900));
    check_layout(NSMakeRect(300, 40, 900, 400), CGSizeMake(1600, 900));
    check_layout(NSMakeRect(300, 40, 900, 760), CGSizeMake(900, 1600));
    check_layout(NSMakeRect(300, 40, 200, 760), CGSizeMake(900, 1600));
    check_layout(NSMakeRect(300, 40, 900, 760), CGSizeZero);

    [NSApplication sharedApplication];
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 900, 700) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
    window.releasedWhenClosed = NO;
    NSView *parent = window.contentView;
    int fd = open(argv[1], O_RDONLY);
    struct stat info;
    assert(fd >= 0 && fstat(fd, &info) == 0);
    // Its own pool, so nothing the test touched is still held at the end.
    __weak TBFilmBar *bar;
    @autoreleasepool {
    void *handle = tb_media_open((__bridge void *)parent, fd, info.st_size, argv[1], TBPaneVideo, false, 1);
    TBPlayerView *film = (__bridge TBPlayerView *)handle;
    film.player.muted = YES;
    bar = film.bar;
    __weak AVPlayer *player = film.player;
    tb_media_place(handle, 0, 0, 900, 700);
    assert(film.hidden && bar.hidden);
    tb_media_set_hidden(handle, false);
    assert(!film.hidden && !bar.hidden && bar.superview == parent);
    run_until("the film is ready", ^BOOL { return player.currentItem.status == AVPlayerItemStatusReadyToPlay && film.filmSize.width > 0 && bar.track.enabled; });
    assert(!NSIntersectsRect(film.frame, bar.frame) && film.controlsStyle == AVPlayerViewControlsStyleNone);
    double length = bar.duration;
    assert([bar.length.stringValue isEqualToString:tb_clock(length)]);

    tb_media_set_dark(handle, false);
    assert([bar.play.effectiveAppearance.name isEqualToString:NSAppearanceNameAqua]);
    tb_media_set_dark(handle, true);
    assert([bar.play.effectiveAppearance.name isEqualToString:NSAppearanceNameDarkAqua]);
    assert([bar.play.image.accessibilityDescription isEqualToString:@"Play"] && [bar.mute.image.accessibilityDescription isEqualToString:@"Unmute"]);

    // A picture of the bar, to look at, when a folder's given.
    if (getenv("TB_BAR_SHOTS")) {
      for (NSString *look in @[ NSAppearanceNameDarkAqua, NSAppearanceNameAqua ]) {
        for (NSNumber *width in @[ @860, @320 ]) {
          bar.appearance = [NSAppearance appearanceNamed:look];
          [bar setFrameSize:NSMakeSize(width.doubleValue, TBBarHeight)];
          bar.track.doubleValue = 0.4;
          [bar layoutSubtreeIfNeeded];
          NSBitmapImageRep *shot = [bar bitmapImageRepForCachingDisplayInRect:bar.bounds];
          [bar cacheDisplayInRect:bar.bounds toBitmapImageRep:shot];
          NSString *name = [NSString stringWithFormat:@"%s/%@-%@.png", getenv("TB_BAR_SHOTS"), look, width];
          [[shot representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:name atomically:YES];
        }
      }
    }

    // A speed picked while it's paused doesn't start it, and is used once it plays.
    NSMenuItem *twice = [NSMenuItem new];
    twice.representedObject = @2;
    [bar speedPicked:twice];
    assert(player.rate == 0 && [bar.speed.title isEqualToString:@"2×"]);
    [film keyDown:key(' ')];
    assert(player.rate == 2);
    run_until("Play turns to Pause", ^BOOL { return [bar.play.accessibilityLabel isEqualToString:@"Pause"]; });

    // Moving the track holds it still, ends on the last place asked for, and plays on.
    bar.track.held(YES);
    assert(player.rate == 0);
    for (int i = 1; i <= 20; i++) {
      bar.track.doubleValue = i / 40.0;
      [bar moved];
    }
    run_until("the seeks settle", ^BOOL { return !bar.seeking; });
    assert(fabs(CMTimeGetSeconds(player.currentTime) - length / 2) < 0.1);
    bar.track.held(NO);
    assert(player.rate == 2);

    // At its end it stops, and plays again from the start.
    run_until("the end", ^BOOL { return player.rate == 0 && CMTimeGetSeconds(player.currentTime) >= length - 0.05; });
    [bar.play performClick:nil];
    run_until("it starts over", ^BOOL { double at = CMTimeGetSeconds(player.currentTime); return player.rate == 2 && at > 0 && at < length / 2; });
    [film keyDown:key(' ')];
    assert(player.rate == 0);

    tb_media_close(handle);
    assert(bar.player == nil && bar.ticks == nil && parent.subviews.count == 0);
    }
    run_until("nothing's left of it", ^BOOL { return bar == nil && parent.subviews.count == 0; });
    puts("PASS: the bar stays off the picture, plays, seeks, replays and closes");
  }
  return 0;
}
