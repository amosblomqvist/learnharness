// LearnHarness — native macOS shell (Cocoa + WKWebView, no Electron).
//
// This file is the whole native app. It replaces electron/main.cjs and
// electron/preload.cjs on macOS:
//
//   - starts Contents/MacOS/lh-server, one Bun executable that runs
//     native/host.cjs; the host runs the Hono server child (the same
//     executable again) and the app origin, as electron/main.cjs did;
//   - opens the main window (hidden-inset title bar, traffic lights at
//     {16, 22.5}, theme background) with one WKWebView on the app origin;
//   - injects window.lh (the same API as electron/preload.cjs) and answers it
//     through one WKScriptMessageHandlerWithReply, only for the main frame of
//     a trusted app window at the exact app origin;
//   - owns menus, zoom, appearance, dialogs, downloads, external links and the
//     sign-in browser windows (child WKWebViews with a persistent cookie store).
//
// Build: npm run native:mac (scripts/build-native-macos.mjs). See native/README.md.

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static const CGFloat kTrafficX = 16.0;
static const CGFloat kTrafficY = 22.5;
static const CGFloat kSidebarAutoclose = 928.0; // components/sidebar.tsx SIDEBAR_AUTOCLOSE
static const double kZoomLadder[] = {0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2};
static const int kZoomCount = 8;
static NSString *const kSignInStoreUUID = @"6C1F5E0B-2A57-4C4B-9C1C-4C48A6F2B7D1";

#pragma mark - Logging

static NSString *gUserData;
static NSFileHandle *gLog;

static void LHLog(NSString *format, ...) NS_FORMAT_FUNCTION(1, 2);
static void LHLog(NSString *format, ...) {
  va_list args;
  va_start(args, format);
  NSString *line = [[NSString alloc] initWithFormat:format arguments:args];
  va_end(args);
  NSString *stamped = [NSString stringWithFormat:@"[%@] %@\n", [[NSDate date] description], line];
  fputs(stamped.UTF8String, stderr);
  @try {
    [gLog writeData:[stamped dataUsingEncoding:NSUTF8StringEncoding]];
  } @catch (__unused NSException *e) {
  }
}

#pragma mark - Colors (port of electron/appearance-chrome.cjs chromeColors)

static NSColor *LHColorFromHex(NSString *hex) {
  if (![hex isKindOfClass:[NSString class]]) return nil;
  NSString *h = [hex hasPrefix:@"#"] ? [hex substringFromIndex:1] : hex;
  if (h.length == 3) {
    h = [NSString stringWithFormat:@"%C%C%C%C%C%C", [h characterAtIndex:0], [h characterAtIndex:0],
                                   [h characterAtIndex:1], [h characterAtIndex:1], [h characterAtIndex:2],
                                   [h characterAtIndex:2]];
  }
  if (h.length != 6) return nil;
  NSCharacterSet *notHex = [[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdefABCDEF"] invertedSet];
  if ([h rangeOfCharacterFromSet:notHex].location != NSNotFound) return nil;
  unsigned int value = 0;
  [[NSScanner scannerWithString:h] scanHexInt:&value];
  return [NSColor colorWithSRGBRed:((value >> 16) & 0xff) / 255.0
                             green:((value >> 8) & 0xff) / 255.0
                              blue:(value & 0xff) / 255.0
                             alpha:1.0];
}

#pragma mark - Web view

@interface LHWebView : WKWebView
@property(nonatomic, strong) NSEvent *lastMouseDown;
@property(nonatomic, copy) void (^onFileDrag)(NSArray<NSURL *> *urls);
@end

@implementation LHWebView
- (void)mouseDown:(NSEvent *)event {
  self.lastMouseDown = event;
  [super mouseDown:event];
}
- (NSArray<NSURL *> *)fileURLsFrom:(id<NSDraggingInfo>)sender {
  NSArray *urls = [sender.draggingPasteboard readObjectsForClasses:@[ [NSURL class] ]
                                                           options:@{NSPasteboardURLReadingFileURLsOnlyKey : @YES}];
  return urls ?: @[];
}
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender {
  NSArray *urls = [self fileURLsFrom:sender];
  if (urls.count && self.onFileDrag) self.onFileDrag(urls);
  return [super draggingEntered:sender];
}
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
  NSArray *urls = [self fileURLsFrom:sender];
  if (urls.count && self.onFileDrag) self.onFileDrag(urls);
  return [super performDragOperation:sender];
}
@end

#pragma mark - Sign-in browser window

@interface LHSignInWindow : NSObject <NSWindowDelegate, WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) WKWebView *webView;
@property(nonatomic, strong) NSTextField *address;
@property(nonatomic, copy) void (^onClose)(LHSignInWindow *w);
- (void)load:(NSURL *)url;
@end

@implementation LHSignInWindow
- (instancetype)init {
  if ((self = [super init])) {
    NSRect frame = NSMakeRect(0, 0, 560, 760);
    _window = [[NSWindow alloc] initWithContentRect:frame
                                          styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                    NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable
                                            backing:NSBackingStoreBuffered
                                              defer:NO];
    _window.title = @"Sign in — LearnHarness";
    _window.releasedWhenClosed = NO;
    _window.delegate = self;
    [_window center];

    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    // A persistent store of its own: provider cookies survive relaunches and
    // never mix with the app origin's storage.
    config.websiteDataStore = [WKWebsiteDataStore dataStoreForIdentifier:[[NSUUID alloc] initWithUUIDString:kSignInStoreUUID]];
    NSView *content = _window.contentView;
    CGFloat bar = 36;
    _webView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, frame.size.width, frame.size.height - bar)
                                  configuration:config];
    _webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    _webView.navigationDelegate = self;
    _webView.UIDelegate = self;
    [content addSubview:_webView];

    NSView *top = [[NSView alloc] initWithFrame:NSMakeRect(0, frame.size.height - bar, frame.size.width, bar)];
    top.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
    _address = [NSTextField labelWithString:@""];
    _address.frame = NSMakeRect(10, 9, frame.size.width - 150, 18);
    _address.autoresizingMask = NSViewWidthSizable;
    _address.lineBreakMode = NSLineBreakByTruncatingMiddle;
    _address.textColor = NSColor.secondaryLabelColor;
    _address.font = [NSFont systemFontOfSize:12];
    [top addSubview:_address];
    NSButton *open = [NSButton buttonWithTitle:@"Open in Browser" target:self action:@selector(openInBrowser:)];
    open.frame = NSMakeRect(frame.size.width - 136, 4, 128, 28);
    open.autoresizingMask = NSViewMinXMargin;
    open.bezelStyle = NSBezelStyleRounded;
    [top addSubview:open];
    [content addSubview:top];
  }
  return self;
}
- (void)load:(NSURL *)url {
  self.address.stringValue = url.absoluteString ?: @"";
  [self.webView loadRequest:[NSURLRequest requestWithURL:url]];
  [self.window makeKeyAndOrderFront:nil];
  [NSApp activateIgnoringOtherApps:YES];
}
- (void)openInBrowser:(id)sender {
  NSURL *url = self.webView.URL;
  if ([url.scheme isEqualToString:@"https"] || [url.scheme isEqualToString:@"http"]) [[NSWorkspace sharedWorkspace] openURL:url];
}
- (void)windowWillClose:(NSNotification *)note {
  [self.webView stopLoading];
  if (self.onClose) self.onClose(self);
}
static BOOL LHIsLoopback(NSURL *url) {
  NSString *host = url.host.lowercaseString;
  return [host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"] || [host isEqualToString:@"::1"];
}
- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationAction:(WKNavigationAction *)action
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
  NSString *scheme = action.request.URL.scheme.lowercaseString;
  BOOL web = [scheme isEqualToString:@"https"] || [scheme isEqualToString:@"about"] || [scheme isEqualToString:@"blob"] ||
             [scheme isEqualToString:@"data"] || [scheme isEqualToString:@"http"];
  decisionHandler(web ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)navigation {
  self.address.stringValue = webView.URL.absoluteString ?: @"";
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
  self.address.stringValue = webView.URL.absoluteString ?: @"";
  // The OAuth callback lands on the local sign-in listener: done, close.
  if (LHIsLoopback(webView.URL)) {
    __weak NSWindow *w = self.window;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      [w performClose:nil];
    });
  }
}
- (WKWebView *)webView:(WKWebView *)webView
    createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
               forNavigationAction:(WKNavigationAction *)action
                    windowFeatures:(WKWindowFeatures *)features {
  // Popups (provider account pickers) stay in this one window.
  if (action.request.URL) [webView loadRequest:action.request];
  return nil;
}
@end

#pragma mark - App delegate

@interface LHApp : NSObject <NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
                             WKScriptMessageHandlerWithReply, WKDownloadDelegate, NSMenuItemValidation>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) LHWebView *webView;
@property(nonatomic, strong) NSURL *appURL;
@property(nonatomic, strong) NSDictionary *cookie;
@property(nonatomic) BOOL devMode;
@property(nonatomic, copy) NSString *appearanceMode;
@property(nonatomic, strong) NSColor *chromeColor;
@property(nonatomic) pid_t hostPid;
@property(nonatomic) int hostFd;
@property(nonatomic, strong) dispatch_source_t hostSource;
@property(nonatomic, strong) NSMutableData *hostBuffer;
@property(nonatomic, strong) NSMutableDictionary<NSString *, void (^)(id, NSString *)> *pending;
@property(nonatomic) NSUInteger nextId;
@property(nonatomic, strong) NSMutableArray<LHSignInWindow *> *signInWindows;
@property(nonatomic) BOOL firstWindowOpen;
@property(nonatomic) BOOL firstWindowShown;
@property(nonatomic) BOOL currentIsFirstWindow;
@property(nonatomic) BOOL layingOutLights;
@property(nonatomic, weak) NSView *observedTitlebar;
@property(nonatomic) BOOL startupObserving;
@property(nonatomic, strong) id eventMonitor;
@property(nonatomic) BOOL quitting;
@property(nonatomic, strong) NSString *pendingOpenSettings;
@property(nonatomic, strong) NSDate *launchStart;
@end

@implementation LHApp

- (instancetype)init {
  if ((self = [super init])) {
    _pending = [NSMutableDictionary dictionary];
    _signInWindows = [NSMutableArray array];
    _hostBuffer = [NSMutableData data];
    _hostFd = -1;
    _appearanceMode = @"dark";
    _chromeColor = LHColorFromHex(@"#141414");
    _launchStart = [NSDate date];
  }
  return self;
}

#pragma mark Host process

- (void)startHost {
  NSString *res = NSBundle.mainBundle.resourcePath;
  // One Bun executable holds the host, the server and their dependencies
  // (native/bun/main.mjs); with no LH_NATIVE_ROLE it runs the host.
  NSString *host = [NSBundle.mainBundle.executablePath.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"lh-server"];
  NSString *serverDir = [res stringByAppendingPathComponent:@"server"];
  NSString *logPath = [gUserData stringByAppendingPathComponent:@"logs/host.log"];

  int sv[2];
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) != 0) {
    [self fatal:@"Could not create the host link."];
    return;
  }
  fcntl(sv[0], F_SETFD, FD_CLOEXEC);

  NSMutableArray *env = [NSMutableArray array];
  for (char **e = environ; *e; e++) {
    NSString *kv = [NSString stringWithUTF8String:*e];
    if ([kv hasPrefix:@"LH_NATIVE_"] || [kv hasPrefix:@"LH_APP_ROOT="] || [kv hasPrefix:@"NODE_OPTIONS="] || [kv hasPrefix:@"ELECTRON_RUN_AS_NODE="] || [kv hasPrefix:@"BUN_"]) continue;
    [env addObject:kv];
  }
  [env addObject:[@"LH_NATIVE_USER_DATA=" stringByAppendingString:gUserData]];
  [env addObject:[@"LH_NATIVE_SERVER_DIR=" stringByAppendingString:serverDir]];
  [env addObject:[@"LH_APP_ROOT=" stringByAppendingString:serverDir]];
  char **envp = calloc(env.count + 1, sizeof(char *));
  for (NSUInteger i = 0; i < env.count; i++) envp[i] = strdup([env[i] UTF8String]);

  posix_spawn_file_actions_t fa;
  posix_spawn_file_actions_init(&fa);
  posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0);
  posix_spawn_file_actions_addopen(&fa, 1, logPath.fileSystemRepresentation, O_WRONLY | O_CREAT | O_APPEND, 0600);
  posix_spawn_file_actions_adddup2(&fa, 1, 2);
  posix_spawn_file_actions_adddup2(&fa, sv[1], 3);
  posix_spawn_file_actions_addinherit_np(&fa, 3);
  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  posix_spawnattr_setflags(&attr, POSIX_SPAWN_CLOEXEC_DEFAULT);

  char *argv[] = {(char *)host.fileSystemRepresentation, NULL};
  pid_t pid = 0;
  int rc = posix_spawn(&pid, argv[0], &fa, &attr, argv, envp);
  posix_spawn_file_actions_destroy(&fa);
  posix_spawnattr_destroy(&attr);
  for (NSUInteger i = 0; i < env.count; i++) free(envp[i]);
  free(envp);
  close(sv[1]);
  if (rc != 0) {
    close(sv[0]);
    [self fatal:[NSString stringWithFormat:@"Could not start the bundled server executable (%s).", strerror(rc)]];
    return;
  }
  self.hostPid = pid;
  self.hostFd = sv[0];
  LHLog(@"host started: pid %d", pid);

  dispatch_source_t src = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, (uintptr_t)sv[0], 0, dispatch_get_main_queue());
  __weak LHApp *weakSelf = self;
  dispatch_source_set_event_handler(src, ^{
    [weakSelf readHost];
  });
  self.hostSource = src;
  dispatch_resume(src);

  dispatch_source_t exitSrc = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, (uintptr_t)pid, DISPATCH_PROC_EXIT, dispatch_get_main_queue());
  dispatch_source_set_event_handler(exitSrc, ^{
    int status = 0;
    waitpid(pid, &status, WNOHANG);
    dispatch_source_cancel(exitSrc);
    [weakSelf hostExited:status];
  });
  dispatch_resume(exitSrc);
}

- (void)readHost {
  uint8_t buf[65536];
  ssize_t n = read(self.hostFd, buf, sizeof buf);
  if (n <= 0) {
    if (n < 0 && (errno == EAGAIN || errno == EINTR)) return;
    dispatch_source_cancel(self.hostSource);
    return;
  }
  [self.hostBuffer appendBytes:buf length:(NSUInteger)n];
  while (YES) {
    NSRange nl = [self.hostBuffer rangeOfData:[NSData dataWithBytes:"\n" length:1]
                                      options:0
                                        range:NSMakeRange(0, self.hostBuffer.length)];
    if (nl.location == NSNotFound) break;
    NSData *line = [self.hostBuffer subdataWithRange:NSMakeRange(0, nl.location)];
    [self.hostBuffer replaceBytesInRange:NSMakeRange(0, nl.location + 1) withBytes:NULL length:0];
    if (!line.length) continue;
    id msg = [NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
    if ([msg isKindOfClass:[NSDictionary class]]) [self onHostMessage:msg];
  }
}

- (void)sendHost:(NSDictionary *)message {
  if (self.hostFd < 0) return;
  NSMutableData *data = [[NSJSONSerialization dataWithJSONObject:message options:0 error:nil] mutableCopy];
  if (!data) return;
  [data appendBytes:"\n" length:1];
  const uint8_t *p = data.bytes;
  size_t left = data.length;
  while (left > 0) {
    ssize_t w = write(self.hostFd, p, left);
    if (w < 0) {
      if (errno == EINTR) continue;
      return;
    }
    p += w;
    left -= (size_t)w;
  }
}

- (void)invokeHost:(NSString *)channel arg:(id)arg reply:(void (^)(id, NSString *))reply {
  if (self.hostFd < 0) {
    reply(nil, @"The LearnHarness host is not running.");
    return;
  }
  NSString *rid = [NSString stringWithFormat:@"%lu", (unsigned long)++self.nextId];
  self.pending[rid] = reply;
  [self sendHost:@{@"op" : @"invoke", @"id" : rid, @"channel" : channel, @"arg" : arg ?: [NSNull null]}];
}

- (void)onHostMessage:(NSDictionary *)msg {
  NSString *op = msg[@"op"];
  if ([op isEqualToString:@"ready"]) {
    NSDictionary *appearance = msg[@"appearance"];
    if ([appearance isKindOfClass:[NSDictionary class]]) {
      self.appearanceMode = [appearance[@"mode"] isEqual:@"light"] ? @"light" : @"dark";
      NSColor *c = LHColorFromHex(appearance[@"color"]);
      if (c) self.chromeColor = c;
    }
    self.devMode = [msg[@"dev"] boolValue];
    self.appURL = [NSURL URLWithString:msg[@"url"]];
    self.cookie = [msg[@"cookie"] isKindOfClass:[NSDictionary class]] ? msg[@"cookie"] : nil;
    LHLog(@"host ready: %@ (%.0f ms after launch)", self.appURL, -[self.launchStart timeIntervalSinceNow] * 1000);
    [self applyAppAppearance];
    [self openMainWindow];
  } else if ([op isEqualToString:@"reply"]) {
    void (^reply)(id, NSString *) = self.pending[msg[@"id"]];
    if (!reply) return;
    [self.pending removeObjectForKey:msg[@"id"]];
    if ([msg[@"ok"] boolValue]) reply(msg[@"value"], nil);
    else reply(nil, [msg[@"error"] isKindOfClass:[NSString class]] ? msg[@"error"] : @"Request failed.");
  } else if ([op isEqualToString:@"emit"]) {
    [self emit:msg[@"channel"] value:[NSNull null]];
  } else if ([op isEqualToString:@"open"]) {
    NSURL *url = [NSURL URLWithString:msg[@"url"]];
    if (url) [self openSignIn:url];
  } else if ([op isEqualToString:@"server-ready"]) {
    LHLog(@"server ready (%.0f ms after launch)", -[self.launchStart timeIntervalSinceNow] * 1000);
  } else if ([op isEqualToString:@"server-exit"]) {
    LHLog(@"server exited: %@", msg);
  } else if ([op isEqualToString:@"fatal"]) {
    [self fatal:[NSString stringWithFormat:@"LearnHarness could not start: %@", msg[@"error"]]];
  }
}

- (void)hostExited:(int)status {
  LHLog(@"host exited (status %d)", status);
  self.hostFd = -1;
  for (NSString *rid in self.pending.allKeys) self.pending[rid](nil, @"The LearnHarness host stopped.");
  [self.pending removeAllObjects];
  if (!self.quitting) [self fatal:@"The LearnHarness server process stopped unexpectedly. Details are in the log."];
}

- (void)fatal:(NSString *)text {
  LHLog(@"fatal: %@", text);
  if (self.quitting) return;
  NSAlert *alert = [[NSAlert alloc] init];
  alert.messageText = @"LearnHarness";
  alert.informativeText = [text stringByAppendingFormat:@"\n\nLog folder: %@/logs", gUserData];
  [alert addButtonWithTitle:@"Quit"];
  [alert addButtonWithTitle:@"Show Log"];
  if ([alert runModal] == NSAlertSecondButtonReturn) {
    [[NSWorkspace sharedWorkspace] openURL:[NSURL fileURLWithPath:[gUserData stringByAppendingPathComponent:@"logs"]]];
  }
  self.quitting = YES;
  [NSApp terminate:nil];
}

#pragma mark Window

- (NSString *)bridgeScript {
  NSString *path = [NSBundle.mainBundle pathForResource:@"bridge" ofType:@"js"];
  NSString *source = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil] ?: @"";
  return [source stringByReplacingOccurrencesOfString:@"__LH_WEB_SUBSCRIPTIONS__" withString:self.devMode ? @"true" : @"false"];
}

- (void)openMainWindow {
  if (self.window) {
    [self.window makeKeyAndOrderFront:nil];
    return;
  }
  BOOL first = !self.firstWindowOpen;
  self.firstWindowOpen = YES;
  self.currentIsFirstWindow = first;
  NSRect frame = NSMakeRect(0, 0, 1440, 900);
  NSRect visible = NSScreen.mainScreen.visibleFrame;
  if (frame.size.width > visible.size.width) frame.size.width = visible.size.width;
  if (frame.size.height > visible.size.height) frame.size.height = visible.size.height;
  NSWindow *win = [[NSWindow alloc] initWithContentRect:frame
                                              styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                        NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable |
                                                        NSWindowStyleMaskFullSizeContentView
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
  win.title = @"LearnHarness";
  win.titleVisibility = NSWindowTitleHidden;
  win.titlebarAppearsTransparent = YES;
  win.minSize = NSMakeSize(640, 600);
  win.releasedWhenClosed = NO;
  win.delegate = self;
  win.tabbingMode = NSWindowTabbingModeDisallowed;
  win.collectionBehavior |= NSWindowCollectionBehaviorFullScreenPrimary;
  [win center];
  win.frameAutosaveName = @"LearnHarnessMain";
  self.window = win;
  [self applyWindowChrome];

  WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
  config.applicationNameForUserAgent = @"LearnHarnessNative/1";
  config.preferences.elementFullscreenEnabled = YES;
  // Stories play sound the learner did not start with a click (the tutor opens them).
  config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
  WKUserContentController *ucc = config.userContentController;
  [ucc addUserScript:[[WKUserScript alloc] initWithSource:[self bridgeScript]
                                            injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                         forMainFrameOnly:YES]];
  [ucc addScriptMessageHandlerWithReply:self contentWorld:WKContentWorld.pageWorld name:@"lh"];

  LHWebView *web = [[LHWebView alloc] initWithFrame:win.contentView.bounds configuration:config];
  web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  web.navigationDelegate = self;
  web.UIDelegate = self;
  web.inspectable = YES;
  web.allowsMagnification = NO;
  [web setValue:@NO forKey:@"drawsBackground"];
  web.underPageBackgroundColor = self.chromeColor;
  __weak LHApp *weakSelf = self;
  web.onFileDrag = ^(NSArray<NSURL *> *urls) {
    [weakSelf registerFiles:urls completion:nil];
  };
  [win.contentView addSubview:web];
  self.webView = web;

  if (first && !self.devMode) {
    self.startupObserving = YES;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
      weakSelf.startupObserving = NO;
    });
  }

  void (^load)(void) = ^{
    [web loadRequest:[NSURLRequest requestWithURL:weakSelf.appURL]];
  };
  if (self.cookie) {
    NSString *header = [NSString stringWithFormat:@"%@=%@; Path=/; HttpOnly; SameSite=Strict", self.cookie[@"name"], self.cookie[@"value"]];
    NSArray *cookies = [NSHTTPCookie cookiesWithResponseHeaderFields:@{@"Set-Cookie" : header} forURL:self.appURL];
    WKHTTPCookieStore *store = config.websiteDataStore.httpCookieStore;
    if (cookies.count) {
      [store setCookie:cookies.firstObject completionHandler:load];
    } else {
      LHLog(@"desktop cookie could not be built");
      load();
    }
  } else {
    load();
  }
  // Like Electron's show:false + ready-to-show: show on first paint, but
  // never wait longer than 3 s.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    [weakSelf showWindowIfNeeded];
  });
}

- (void)showWindowIfNeeded {
  if (!self.window || self.window.isVisible) return;
  [self.window makeKeyAndOrderFront:nil];
  [NSApp activateIgnoringOtherApps:YES];
  [self layoutTrafficLights];
}

- (void)applyWindowChrome {
  if (!self.window) return;
  self.window.backgroundColor = self.chromeColor;
  self.webView.underPageBackgroundColor = self.chromeColor;
}

- (void)applyAppAppearance {
  // electron themeSourceFor: light pins light; dark follows the system.
  NSApp.appearance = [self.appearanceMode isEqualToString:@"light"] ? [NSAppearance appearanceNamed:NSAppearanceNameAqua] : nil;
}

- (void)layoutTrafficLights {
  NSWindow *win = self.window;
  if (!win || (win.styleMask & NSWindowStyleMaskFullScreen)) return;
  NSButton *close = [win standardWindowButton:NSWindowCloseButton];
  NSButton *mini = [win standardWindowButton:NSWindowMiniaturizeButton];
  NSButton *zoom = [win standardWindowButton:NSWindowZoomButton];
  NSView *container = close.superview.superview;
  if (!close || !mini || !zoom || !container || self.layingOutLights) return;
  // AppKit re-lays the title bar out on appearance and key changes and
  // resets this container: follow every frame change, like Electron does.
  if (self.observedTitlebar != container) {
    if (self.observedTitlebar) [[NSNotificationCenter defaultCenter] removeObserver:self name:NSViewFrameDidChangeNotification object:self.observedTitlebar];
    container.postsFrameChangedNotifications = YES;
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(titlebarFrameChanged:) name:NSViewFrameDidChangeNotification object:container];
    self.observedTitlebar = container;
  }
  self.layingOutLights = YES;
  CGFloat buttonHeight = NSHeight(close.frame);
  CGFloat height = buttonHeight + 2 * kTrafficY;
  NSRect cf = container.frame;
  cf.size.height = height;
  cf.origin.y = NSHeight(win.frame) - height;
  container.frame = cf;
  CGFloat spacing = NSMinX(mini.frame) - NSMinX(close.frame);
  if (spacing <= 0) spacing = 20;
  NSArray<NSButton *> *buttons = @[ close, mini, zoom ];
  for (NSUInteger i = 0; i < buttons.count; i++) {
    [buttons[i] setFrameOrigin:NSMakePoint(kTrafficX + i * spacing, (height - buttonHeight) / 2)];
  }
  self.layingOutLights = NO;
}

- (void)titlebarFrameChanged:(NSNotification *)note {
  dispatch_async(dispatch_get_main_queue(), ^{
    [self layoutTrafficLights];
  });
}

- (void)windowDidResize:(NSNotification *)note {
  if (note.object == self.window) [self layoutTrafficLights];
}
- (void)windowDidExitFullScreen:(NSNotification *)note {
  if (note.object == self.window) [self layoutTrafficLights];
}
- (void)windowDidBecomeKey:(NSNotification *)note {
  if (note.object == self.window) [self feedStartup:@{@"ev" : @"focus"}];
}
- (void)windowDidResignKey:(NSNotification *)note {
  if (note.object == self.window) [self feedStartup:@{@"ev" : @"blur"}];
}
- (void)windowWillClose:(NSNotification *)note {
  if (note.object != self.window) return;
  [self feedStartup:@{@"ev" : @"closed"}];
  if (self.observedTitlebar) [[NSNotificationCenter defaultCenter] removeObserver:self name:NSViewFrameDidChangeNotification object:self.observedTitlebar];
  self.observedTitlebar = nil;
  self.startupObserving = NO;
  [self.webView.configuration.userContentController removeScriptMessageHandlerForName:@"lh" contentWorld:WKContentWorld.pageWorld];
  self.webView.navigationDelegate = nil;
  self.webView.UIDelegate = nil;
  self.webView = nil;
  self.window.delegate = nil;
  self.window = nil;
  [self sendHost:@{@"op" : @"windows", @"state" : @"all-closed"}];
}

- (void)feedStartup:(NSDictionary *)event {
  if (!self.startupObserving) return;
  NSMutableDictionary *m = [event mutableCopy];
  m[@"op"] = @"win";
  [self sendHost:m];
}

#pragma mark Bridge (window.lh)

- (BOOL)trustedMessage:(WKScriptMessage *)message {
  if (message.webView != self.webView || !message.frameInfo.isMainFrame || !self.appURL) return NO;
  WKSecurityOrigin *o = message.frameInfo.securityOrigin;
  NSInteger port = self.appURL.port ? self.appURL.port.integerValue : 80;
  return [o.protocol isEqualToString:self.appURL.scheme] && [o.host isEqualToString:self.appURL.host] && o.port == port;
}

- (void)userContentController:(WKUserContentController *)ucc
      didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(void (^)(id _Nullable, NSString *_Nullable))replyHandler {
  NSDictionary *body = [message.body isKindOfClass:[NSDictionary class]] ? message.body : nil;
  NSString *type = [body[@"type"] isKindOfClass:[NSString class]] ? body[@"type"] : @"";
  id payload = body[@"payload"];
  // Zoom and widen are window geometry only; Electron also accepts them
  // without the origin check. Everything else needs the trusted main frame.
  BOOL geometryOnly = [type isEqualToString:@"zoom:get"] || [type isEqualToString:@"expand-window"] ||
                      [type isEqualToString:@"window-drag"] || [type isEqualToString:@"window-dblclick"];
  if (message.webView != self.webView || (!geometryOnly && ![self trustedMessage:message])) {
    replyHandler(nil, @"Untrusted desktop request.");
    return;
  }
  if ([type isEqualToString:@"chatgpt"]) {
    [self invokeHost:@"chatgpt" arg:payload reply:replyHandler];
  } else if ([type isEqualToString:@"subscriptions"]) {
    [self invokeHost:@"subscriptions" arg:payload reply:replyHandler];
  } else if ([type isEqualToString:@"subscriptions:web-browser"]) {
    [self invokeHost:@"web-browser" arg:payload reply:replyHandler];
  } else if ([type isEqualToString:@"startup-message:take"] || [type isEqualToString:@"startup-message:dismiss"]) {
    // Only the first window of this launch (electron: fromFirstWindow).
    if (!self.currentIsFirstWindow || self.devMode) {
      replyHandler([type hasSuffix:@"take"] ? [NSNull null] : @NO, nil);
      return;
    }
    [self invokeHost:[type hasSuffix:@"take"] ? @"startup-take" : @"startup-dismiss" arg:payload reply:replyHandler];
  } else if ([type isEqualToString:@"attachment:pick"]) {
    if (![payload isEqual:@"folder"]) {
      replyHandler(nil, @"Unsupported attachment picker mode.");
      return;
    }
    [self pickFolder:replyHandler];
  } else if ([type isEqualToString:@"zoom:get"]) {
    replyHandler(@(self.webView.pageZoom), nil);
  } else if ([type isEqualToString:@"expand-window"]) {
    [self expandWindow];
    replyHandler(nil, nil);
  } else if ([type isEqualToString:@"appearance"]) {
    [self setAppearanceFrom:payload];
    replyHandler(nil, nil);
  } else if ([type isEqualToString:@"update:get"]) {
    [self invokeHost:@"update-get" arg:nil reply:replyHandler];
  } else if ([type isEqualToString:@"update:check"]) {
    LHLog(@"update check requested: updates are not wired in the native shell");
    [self invokeHost:@"update-check" arg:nil reply:replyHandler];
  } else if ([type isEqualToString:@"update-install"]) {
    LHLog(@"update install requested: updates are not wired in the native shell");
    replyHandler(nil, nil);
  } else if ([type isEqualToString:@"window-drag"]) {
    NSEvent *down = self.webView.lastMouseDown;
    if (down && NSEvent.pressedMouseButtons & 1) [self.window performWindowDragWithEvent:down];
    replyHandler(nil, nil);
  } else if ([type isEqualToString:@"window-dblclick"]) {
    NSString *action = [[NSUserDefaults standardUserDefaults] stringForKey:@"AppleActionOnDoubleClick"];
    if ([action isEqualToString:@"Minimize"]) [self.window performMiniaturize:nil];
    else if (![action isEqualToString:@"None"]) [self.window performZoom:nil];
    replyHandler(nil, nil);
  } else {
    replyHandler(nil, @"Unknown desktop request.");
  }
}

- (void)emit:(NSString *)channel value:(id)value {
  if (!self.webView || ![channel isKindOfClass:[NSString class]]) return;
  NSData *json = [NSJSONSerialization dataWithJSONObject:@[ channel, value ?: [NSNull null] ] options:0 error:nil];
  if (!json) return;
  NSString *args = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
  NSString *js = [NSString stringWithFormat:@"window.__lhNative && window.__lhNative.emit(...%@)", args];
  [self.webView evaluateJavaScript:js completionHandler:nil];
}

- (void)registerFiles:(NSArray<NSURL *> *)urls completion:(void (^)(void))completion {
  NSMutableArray *list = [NSMutableArray array];
  for (NSURL *url in urls) {
    if (!url.isFileURL) continue;
    NSDictionary *attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:url.path error:nil];
    [list addObject:@{
      @"path" : url.path,
      @"name" : url.lastPathComponent ?: @"",
      @"size" : attrs[NSFileSize] ?: @0,
      @"dir" : @([attrs[NSFileType] isEqual:NSFileTypeDirectory]),
    }];
  }
  NSData *json = [NSJSONSerialization dataWithJSONObject:list options:0 error:nil];
  NSString *js = [NSString stringWithFormat:@"window.__lhNative && window.__lhNative.files(%@)",
                                            [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]];
  [self.webView evaluateJavaScript:js
                 completionHandler:^(id r, NSError *e) {
                   if (completion) completion();
                 }];
}

- (void)pickFolder:(void (^)(id, NSString *))reply {
  if (!self.window) {
    reply(nil, @"Untrusted desktop request.");
    return;
  }
  NSOpenPanel *panel = [NSOpenPanel openPanel];
  panel.canChooseDirectories = YES;
  panel.canChooseFiles = NO;
  panel.allowsMultipleSelection = NO;
  [panel beginSheetModalForWindow:self.window
                completionHandler:^(NSModalResponse result) {
                  reply(result == NSModalResponseOK && panel.URL ? panel.URL.path : [NSNull null], nil);
                }];
}

- (void)expandWindow {
  NSRect f = self.window.frame;
  if (f.size.width >= kSidebarAutoclose) return;
  f.size.width = kSidebarAutoclose; // top-left stays fixed, grows right
  [self.window setFrame:f display:YES animate:NO];
}

- (void)setAppearanceFrom:(id)payload {
  NSDictionary *a = [payload isKindOfClass:[NSDictionary class]] ? payload : @{};
  self.appearanceMode = [a[@"mode"] isEqual:@"light"] ? @"light" : @"dark";
  NSColor *bg = LHColorFromHex(a[@"background"]);
  self.chromeColor = bg ?: LHColorFromHex([self.appearanceMode isEqualToString:@"light"] ? @"#f5f5f3" : @"#141414");
  [self applyAppAppearance];
  [self applyWindowChrome];
  dispatch_async(dispatch_get_main_queue(), ^{
    [self layoutTrafficLights];
  });
}

#pragma mark Zoom (owned ladder, electron/main.cjs applyZoom)

- (void)applyZoom:(double)factor {
  if (!self.webView) return;
  factor = MIN(2, MAX(0.75, factor));
  self.webView.pageZoom = factor;
  [self emit:@"lh:zoom" value:@(factor)];
}
- (void)zoomStep:(int)dir {
  double current = self.webView.pageZoom;
  double next = dir > 0 ? kZoomLadder[kZoomCount - 1] : kZoomLadder[0];
  if (dir > 0) {
    for (int i = 0; i < kZoomCount; i++) if (kZoomLadder[i] > current + 0.001) { next = kZoomLadder[i]; break; }
  } else {
    for (int i = kZoomCount - 1; i >= 0; i--) if (kZoomLadder[i] < current - 0.001) { next = kZoomLadder[i]; break; }
  }
  [self applyZoom:next];
}
- (void)zoomIn:(id)sender { [self zoomStep:+1]; }
- (void)zoomOut:(id)sender { [self zoomStep:-1]; }
- (void)actualSize:(id)sender { [self applyZoom:1]; }
- (void)reloadPage:(id)sender { [self.webView reload]; }

- (void)checkForUpdates:(id)sender {
  if (!self.window) [self reopen];
  [self.window makeKeyAndOrderFront:nil];
  [self emit:@"lh:open-settings" value:@"general"];
  [self invokeHost:@"update-check" arg:nil reply:^(id v, NSString *e) {}];
}

- (BOOL)validateMenuItem:(NSMenuItem *)item {
  if (item.action == @selector(zoomIn:) || item.action == @selector(zoomOut:) || item.action == @selector(actualSize:) ||
      item.action == @selector(reloadPage:))
    return self.webView != nil;
  return YES;
}

#pragma mark Navigation and UI delegates (main window)

- (BOOL)isAppOrigin:(NSURL *)url {
  if (!url || !self.appURL) return NO;
  NSNumber *p1 = url.port ?: @80, *p2 = self.appURL.port ?: @80;
  return [url.scheme isEqualToString:self.appURL.scheme] && [url.host isEqualToString:self.appURL.host] && [p1 isEqual:p2];
}

static void LHOpenExternal(NSURL *url) {
  NSString *scheme = url.scheme.lowercaseString;
  if ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"] || [scheme isEqualToString:@"mailto"]) {
    [[NSWorkspace sharedWorkspace] openURL:url];
    return;
  }
  LHLog(@"external link blocked (scheme %@)", [scheme substringToIndex:MIN((NSUInteger)40, scheme.length)]);
}

- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationAction:(WKNavigationAction *)action
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
  NSURL *url = action.request.URL;
  if (action.shouldPerformDownload) {
    decisionHandler(WKNavigationActionPolicyDownload);
    return;
  }
  if (action.targetFrame.isMainFrame || !action.targetFrame) {
    NSString *scheme = url.scheme.lowercaseString;
    if (![self isAppOrigin:url] && ![scheme isEqualToString:@"about"] && ![scheme isEqualToString:@"blob"]) {
      decisionHandler(WKNavigationActionPolicyCancel);
      LHOpenExternal(url);
      return;
    }
    [self feedStartup:@{@"ev" : @"navigate", @"url" : url.absoluteString ?: @"", @"sameDocument" : @NO}];
  }
  decisionHandler(WKNavigationActionPolicyAllow);
}

- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationResponse:(WKNavigationResponse *)response
                      decisionHandler:(void (^)(WKNavigationResponsePolicy))decisionHandler {
  NSString *disposition = nil;
  if ([response.response isKindOfClass:[NSHTTPURLResponse class]]) {
    disposition = [(NSHTTPURLResponse *)response.response valueForHTTPHeaderField:@"Content-Disposition"];
  }
  if (!response.canShowMIMEType || [disposition.lowercaseString hasPrefix:@"attachment"]) {
    decisionHandler(WKNavigationResponsePolicyDownload);
    return;
  }
  decisionHandler(WKNavigationResponsePolicyAllow);
}

- (void)webView:(WKWebView *)webView navigationAction:(WKNavigationAction *)a didBecomeDownload:(WKDownload *)download {
  download.delegate = self;
}
- (void)webView:(WKWebView *)webView navigationResponse:(WKNavigationResponse *)r didBecomeDownload:(WKDownload *)download {
  download.delegate = self;
}
- (void)download:(WKDownload *)download
    decideDestinationUsingResponse:(NSURLResponse *)response
                 suggestedFilename:(NSString *)name
                 completionHandler:(void (^)(NSURL *))completionHandler {
  NSURL *dir = [[NSFileManager defaultManager] URLsForDirectory:NSDownloadsDirectory inDomains:NSUserDomainMask].firstObject;
  NSString *base = name.length ? name.lastPathComponent : @"download";
  NSURL *target = [dir URLByAppendingPathComponent:base];
  for (int i = 1; [[NSFileManager defaultManager] fileExistsAtPath:target.path] && i < 1000; i++) {
    target = [dir URLByAppendingPathComponent:[NSString stringWithFormat:@"%@ (%d)%@%@", base.stringByDeletingPathExtension, i,
                                                                         base.pathExtension.length ? @"." : @"", base.pathExtension]];
  }
  LHLog(@"download → %@", target.path);
  completionHandler(target);
}
- (void)downloadDidFinish:(WKDownload *)download {
  LHLog(@"download finished");
}
- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)data {
  LHLog(@"download failed: %@", error.localizedDescription);
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
  if (webView != self.webView) return;
  [self emit:@"lh:zoom" value:@(webView.pageZoom)];
  if (!self.firstWindowShown) {
    self.firstWindowShown = YES;
    LHLog(@"first page load finished (%.0f ms after launch)", -[self.launchStart timeIntervalSinceNow] * 1000);
    [self feedStartup:@{@"ev" : @"ready-to-show"}];
  }
  [self showWindowIfNeeded];
  if (self.pendingOpenSettings) {
    [self emit:@"lh:open-settings" value:self.pendingOpenSettings];
    self.pendingOpenSettings = nil;
  }
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
  LHLog(@"web content process terminated; reloading");
  [webView reload];
}

- (WKWebView *)webView:(WKWebView *)webView
    createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
               forNavigationAction:(WKNavigationAction *)action
                    windowFeatures:(WKWindowFeatures *)features {
  // window.open is always denied; links go to the real browser.
  if (action.request.URL) LHOpenExternal(action.request.URL);
  return nil;
}

- (void)webView:(WKWebView *)webView
    requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
                          initiatedByFrame:(WKFrameInfo *)frame
                                      type:(WKMediaCaptureType)type
                           decisionHandler:(void (^)(WKPermissionDecision))decisionHandler {
  NSInteger port = self.appURL.port ? self.appURL.port.integerValue : 80;
  BOOL own = [origin.protocol isEqualToString:self.appURL.scheme] && [origin.host isEqualToString:self.appURL.host] && origin.port == port;
  decisionHandler(own ? WKPermissionDecisionGrant : WKPermissionDecisionDeny);
}

- (void)webView:(WKWebView *)webView
    runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
              initiatedByFrame:(WKFrameInfo *)frame
             completionHandler:(void (^)(NSArray<NSURL *> *))completionHandler {
  NSOpenPanel *panel = [NSOpenPanel openPanel];
  panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
  panel.canChooseDirectories = parameters.allowsDirectories;
  panel.canChooseFiles = YES;
  __weak LHApp *weakSelf = self;
  [panel beginSheetModalForWindow:webView.window
                completionHandler:^(NSModalResponse result) {
                  if (result != NSModalResponseOK) {
                    completionHandler(nil);
                    return;
                  }
                  NSArray *urls = panel.URLs;
                  // Paths first, then the files: the change handler can
                  // resolve them at once (window.lh.getPathForFile).
                  [weakSelf registerFiles:urls completion:^{
                    completionHandler(urls);
                  }];
                }];
}

- (void)webView:(WKWebView *)webView
    runJavaScriptAlertPanelWithMessage:(NSString *)message
                      initiatedByFrame:(WKFrameInfo *)frame
                     completionHandler:(void (^)(void))completionHandler {
  NSAlert *alert = [[NSAlert alloc] init];
  alert.messageText = message;
  [alert beginSheetModalForWindow:webView.window completionHandler:^(NSModalResponse r) { completionHandler(); }];
}

- (void)webView:(WKWebView *)webView
    runJavaScriptConfirmPanelWithMessage:(NSString *)message
                        initiatedByFrame:(WKFrameInfo *)frame
                       completionHandler:(void (^)(BOOL))completionHandler {
  NSAlert *alert = [[NSAlert alloc] init];
  alert.messageText = message;
  [alert addButtonWithTitle:@"OK"];
  [alert addButtonWithTitle:@"Cancel"];
  [alert beginSheetModalForWindow:webView.window
                completionHandler:^(NSModalResponse r) { completionHandler(r == NSAlertFirstButtonReturn); }];
}

- (void)webView:(WKWebView *)webView
    runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt
                              defaultText:(NSString *)defaultText
                         initiatedByFrame:(WKFrameInfo *)frame
                        completionHandler:(void (^)(NSString *))completionHandler {
  NSAlert *alert = [[NSAlert alloc] init];
  alert.messageText = prompt;
  NSTextField *field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 260, 24)];
  field.stringValue = defaultText ?: @"";
  alert.accessoryView = field;
  [alert addButtonWithTitle:@"OK"];
  [alert addButtonWithTitle:@"Cancel"];
  [alert beginSheetModalForWindow:webView.window
                completionHandler:^(NSModalResponse r) {
                  completionHandler(r == NSAlertFirstButtonReturn ? field.stringValue : nil);
                }];
}

#pragma mark Sign-in windows

- (void)openSignIn:(NSURL *)url {
  NSString *scheme = url.scheme.lowercaseString;
  if (![scheme isEqualToString:@"https"] && ![scheme isEqualToString:@"http"]) {
    LHLog(@"sign-in page refused (scheme %@)", scheme);
    return;
  }
  LHSignInWindow *w = self.signInWindows.firstObject;
  if (!w) {
    w = [[LHSignInWindow alloc] init];
    __weak LHApp *weakSelf = self;
    w.onClose = ^(LHSignInWindow *closed) {
      [weakSelf.signInWindows removeObject:closed];
    };
    [self.signInWindows addObject:w];
  }
  LHLog(@"sign-in window: %@://%@", url.scheme, url.host);
  [w load:url];
}

#pragma mark Menu

- (NSMenuItem *)item:(NSString *)title action:(SEL)action key:(NSString *)key {
  NSMenuItem *i = [[NSMenuItem alloc] initWithTitle:title action:action keyEquivalent:key ?: @""];
  return i;
}

- (void)installMenu {
  NSMenu *bar = [[NSMenu alloc] init];
  NSString *name = @"LearnHarness";

  NSMenu *app = [[NSMenu alloc] initWithTitle:name];
  [app addItem:[self item:[@"About " stringByAppendingString:name] action:@selector(orderFrontStandardAboutPanel:) key:nil]];
  NSMenuItem *updates = [self item:@"Check for Updates…" action:@selector(checkForUpdates:) key:nil];
  updates.target = self;
  [app addItem:updates];
  [app addItem:[NSMenuItem separatorItem]];
  [app addItem:[self item:[@"Hide " stringByAppendingString:name] action:@selector(hide:) key:@"h"]];
  NSMenuItem *others = [self item:@"Hide Others" action:@selector(hideOtherApplications:) key:@"h"];
  others.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
  [app addItem:others];
  [app addItem:[self item:@"Show All" action:@selector(unhideAllApplications:) key:nil]];
  [app addItem:[NSMenuItem separatorItem]];
  [app addItem:[self item:[@"Quit " stringByAppendingString:name] action:@selector(terminate:) key:@"q"]];
  NSMenuItem *appItem = [[NSMenuItem alloc] init];
  appItem.submenu = app;
  [bar addItem:appItem];

  NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
  [edit addItem:[self item:@"Undo" action:NSSelectorFromString(@"undo:") key:@"z"]];
  NSMenuItem *redo = [self item:@"Redo" action:NSSelectorFromString(@"redo:") key:@"z"];
  redo.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
  [edit addItem:redo];
  [edit addItem:[NSMenuItem separatorItem]];
  [edit addItem:[self item:@"Cut" action:@selector(cut:) key:@"x"]];
  [edit addItem:[self item:@"Copy" action:@selector(copy:) key:@"c"]];
  [edit addItem:[self item:@"Paste" action:@selector(paste:) key:@"v"]];
  [edit addItem:[self item:@"Select All" action:@selector(selectAll:) key:@"a"]];
  NSMenuItem *editItem = [[NSMenuItem alloc] init];
  editItem.submenu = edit;
  [bar addItem:editItem];

  NSMenu *view = [[NSMenu alloc] initWithTitle:@"View"];
  NSMenuItem *reload = [self item:@"Reload" action:@selector(reloadPage:) key:@"r"];
  reload.target = self;
  [view addItem:reload];
  [view addItem:[NSMenuItem separatorItem]];
  NSMenuItem *actual = [self item:@"Actual Size" action:@selector(actualSize:) key:@"0"];
  actual.target = self;
  [view addItem:actual];
  NSMenuItem *zin = [self item:@"Zoom In" action:@selector(zoomIn:) key:@"+"];
  zin.target = self;
  [view addItem:zin];
  // ⌘= (no Shift) is the key most layouts send for "+": a hidden twin.
  NSMenuItem *zin2 = [self item:@"Zoom In" action:@selector(zoomIn:) key:@"="];
  zin2.target = self;
  zin2.hidden = YES;
  zin2.allowsKeyEquivalentWhenHidden = YES;
  [view addItem:zin2];
  NSMenuItem *zout = [self item:@"Zoom Out" action:@selector(zoomOut:) key:@"-"];
  zout.target = self;
  [view addItem:zout];
  [view addItem:[NSMenuItem separatorItem]];
  NSMenuItem *fs = [self item:@"Toggle Full Screen" action:@selector(toggleFullScreen:) key:@"f"];
  fs.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagControl;
  [view addItem:fs];
  NSMenuItem *viewItem = [[NSMenuItem alloc] init];
  viewItem.submenu = view;
  [bar addItem:viewItem];

  NSMenu *window = [[NSMenu alloc] initWithTitle:@"Window"];
  [window addItem:[self item:@"Minimize" action:@selector(performMiniaturize:) key:@"m"]];
  [window addItem:[self item:@"Zoom" action:@selector(performZoom:) key:nil]];
  [window addItem:[self item:@"Close" action:@selector(performClose:) key:@"w"]];
  NSMenuItem *windowItem = [[NSMenuItem alloc] init];
  windowItem.submenu = window;
  [bar addItem:windowItem];
  NSApp.windowsMenu = window;

  NSApp.mainMenu = bar;
}

#pragma mark Application lifecycle

- (void)applicationDidFinishLaunching:(NSNotification *)note {
  [self installMenu];
  __weak LHApp *weakSelf = self;
  self.eventMonitor = [NSEvent
      addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown | NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown |
                                           NSEventMaskScrollWheel
                                   handler:^NSEvent *(NSEvent *event) {
                                     LHApp *s = weakSelf;
                                     if (s.startupObserving && event.window == s.window) {
                                       [s feedStartup:@{@"ev" : event.type == NSEventTypeKeyDown ? @"key" : @"mouse"}];
                                     }
                                     return event;
                                   }];
  [self startHost];
}

- (void)reopen {
  if (self.window || !self.appURL) return;
  [self sendHost:@{@"op" : @"windows", @"state" : @"reopened"}];
  [self openMainWindow];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
  if (!self.window) [self reopen];
  return YES;
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
  return NO; // macOS convention: stay resident, reopen from the Dock
}

- (BOOL)applicationSupportsSecureRestorableState:(NSApplication *)app {
  return YES;
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
  self.quitting = YES;
  // The child must not outlive us: the host stops the server on "quit",
  // on SIGTERM, and when this link closes.
  [self sendHost:@{@"op" : @"quit"}];
  if (self.hostPid > 0) kill(self.hostPid, SIGTERM);
  return NSTerminateNow;
}

@end

#pragma mark - main

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSApplication *app = [NSApplication sharedApplication];
    NSString *bundleId = NSBundle.mainBundle.bundleIdentifier ?: @"com.learnharness.native";
    // One instance owns the data dir: a second launch focuses the first.
    for (NSRunningApplication *other in [NSRunningApplication runningApplicationsWithBundleIdentifier:bundleId]) {
      if (other.processIdentifier != getpid()) {
        [other activateWithOptions:NSApplicationActivateAllWindows];
        return 0;
      }
    }
    NSString *support = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
    const char *override = getenv("LH_USER_DATA");
    gUserData = override && *override ? [NSString stringWithUTF8String:override]
                                      : [support stringByAppendingPathComponent:@"LearnHarness-Native"];
    NSString *logs = [gUserData stringByAppendingPathComponent:@"logs"];
    [[NSFileManager defaultManager] createDirectoryAtPath:logs withIntermediateDirectories:YES attributes:nil error:nil];
    NSString *logPath = [logs stringByAppendingPathComponent:@"main.log"];
    if (![[NSFileManager defaultManager] fileExistsAtPath:logPath])
      [[NSFileManager defaultManager] createFileAtPath:logPath contents:nil attributes:@{NSFilePosixPermissions : @0600}];
    gLog = [NSFileHandle fileHandleForWritingAtPath:logPath];
    [gLog seekToEndOfFile];
    signal(SIGPIPE, SIG_IGN);
    LHLog(@"native shell starting (%@)", NSBundle.mainBundle.bundlePath);

    LHApp *delegate = [[LHApp alloc] init];
    app.delegate = delegate;
    app.activationPolicy = NSApplicationActivationPolicyRegular;
    [app run];
  }
  return 0;
}
