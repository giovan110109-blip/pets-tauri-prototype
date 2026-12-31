import AppKit
import Foundation
import WebKit

// Standalone debug-only process. No Tauri, URL opener, or WK script message handlers.
@MainActor final class GameWindow:NSObject,WKNavigationDelegate,WKUIDelegate,NSWindowDelegate {
  var view:WKWebView!
  var window:NSWindow!
  private var initial=false
  private var guest=false
  private var pulling=false
  let marker=URL(string:"https://game-window.invalid/")!
  func start(document:String,rulePath:String) {
    let config=WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.userContentController=WKUserContentController()
    // WebRTC can use transports outside the URL loading rules.
    config.userContentController.addUserScript(WKUserScript(source: """
      for (const key of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport']) {
        Object.defineProperty(window,key,{value:undefined,configurable:false,writable:false})
      }
      """, injectionTime:.atDocumentStart, forMainFrameOnly:false))
    let rules = #"[{"trigger":{"url-filter":".*"},"action":{"type":"block"}},{"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},{"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}}]"#
    WKContentRuleListStore(url:URL(fileURLWithPath:rulePath,isDirectory:true))!.compileContentRuleList(forIdentifier:"isolated-game",encodedContentRuleList:rules){ list,_ in
      guard let list else {exit(10)}
      config.userContentController.add(list)
      self.view=WKWebView(frame:NSRect(x:0,y:0,width:660,height:570),configuration:config)
      self.view.unregisterDraggedTypes()
      self.view.uiDelegate=self
      self.view.navigationDelegate=self
      self.window=NSWindow(contentRect:self.view.frame,styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
      self.window.title="小游戏 · 独立窗口"
      self.window.minSize=NSSize(width:400,height:450)
      self.window.contentView=self.view
      self.window.center()
      self.window.delegate=self
      self.window.makeKeyAndOrderFront(nil)
      NSApplication.shared.activate()
      self.view.loadHTMLString(document,baseURL:self.marker)
    }
  }
  func webView(_ view:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void){
    let url=action.request.url?.absoluteString
    if action.targetFrame?.isMainFrame==true && !initial && (url==marker.absoluteString||url=="about:blank"){
      initial=true;decisionHandler(.allow)
    }else if action.targetFrame?.isMainFrame==false && url=="about:srcdoc" && !guest {
      guest=true;decisionHandler(.allow)
    }else{decisionHandler(.cancel)}
  }
  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    completionHandler(nil)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView){exit(11)}
  func windowWillClose(_ note:Notification){exit(0)}
  func webView(_ view:WKWebView,didFinish navigation:WKNavigation!){
    guard !pulling else{return};pulling=true
    Task { @MainActor in
      while true {
        if let event=(try? await view.callAsyncJavaScript("return window.nativeHost?.take()",arguments:[:],in:nil,contentWorld:.page)) as? [String:Any] {
          if event["closed"] as? Bool==true{exit(0)}
          if let bytes=try? JSONSerialization.data(withJSONObject:event),bytes.count<=12*1024{
            FileHandle.standardOutput.write(bytes);FileHandle.standardOutput.write(Data([10]))
          }
        }
        try? await Task.sleep(nanoseconds:120_000_000)
      }
    }
  }
  func update(_ line:String) async {
    guard line.utf8.count<=72*1024, let v=(try? JSONSerialization.jsonObject(with:Data(line.utf8))) as? [String:Any] else{return}
    if v["closed"] as? Bool==true{exit(0)}
    guard let view else{return}
    let _=try? await view.callAsyncJavaScript("window.nativeHost?.update(ack); return true",arguments:["ack":v],in:nil,contentWorld:.page)
  }
}
MainActor.assumeIsolated {
  guard CommandLine.arguments.count==2 else{exit(8)}
  let app=NSApplication.shared
  app.setActivationPolicy(.regular)
  let native=GameWindow()
  DispatchQueue.global(qos:.userInitiated).async {
    guard let line=readLine(),line.utf8.count<=33*1024*1024, let document=try? JSONDecoder().decode(String.self,from:Data(line.utf8)) else{exit(9)}
    let rulePath=CommandLine.arguments[1];Task { @MainActor in native.start(document:document,rulePath:rulePath) }
    while let line=readLine() {
      let done=DispatchSemaphore(value:0)
      Task { @MainActor in await native.update(line);done.signal() }
      done.wait()
    }
    exit(0)
  }
  app.run()
}
