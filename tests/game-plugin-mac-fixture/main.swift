import AppKit
import WebKit
import Foundation

@MainActor final class Seat: NSObject, WKNavigationDelegate {
  var frame: WKFrameInfo?
  var requested=false
  var denied=0
  let view: WKWebView
  let base=URL(string:"https://fixture-window.invalid/")!
  init(_ html:String, _ rules:WKContentRuleList) {
    let cfg=WKWebViewConfiguration();cfg.websiteDataStore = .nonPersistent()
    cfg.userContentController=WKUserContentController()
    cfg.userContentController.add(rules)
    view=WKWebView(frame:NSRect(x:0,y:0,width:720,height:540),configuration:cfg)
    super.init()
    view.navigationDelegate=self
    view.loadHTMLString(html,baseURL:base)
  }
  func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void){
    let url=action.request.url?.absoluteString
    if action.targetFrame?.isMainFrame==true && !requested && (url==base.absoluteString||url=="about:blank"){
      requested=true;decisionHandler(.allow)
    }else if let target=action.targetFrame,!target.isMainFrame,url=="about:srcdoc",frame==nil{
      frame=target;decisionHandler(.allow)
    }else{denied+=1;decisionHandler(.cancel)}
  }
  func js(_ expr:String,_ params:[String:Any]=[:],child:Bool=false) async throws->Any? {
    try await view.callAsyncJavaScript(expr,arguments:params,in:child ? frame:nil,contentWorld:.page)
  }
  func wait(_ script:String,child:Bool=false) async throws {
    for _ in 0..<100 {
      if !child || frame != nil {
        if (try? await js(script,child:child)) as? Bool==true{return}
      }
      try await Task.sleep(nanoseconds:100_000_000)
    }
    throw NSError(domain:"fixture timeout",code:1)
  }
}
@MainActor final class Harness {
  var seats=[Seat]()
  var rules:WKContentRuleList?
  func setup(dir:String,paths:[String]) {
    let ruleHome=URL(fileURLWithPath:dir,isDirectory:true)
    let noNetwork = #"[{"trigger":{"url-filter":".*"},"action":{"type":"block"}},{"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},{"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}}]"#
    WKContentRuleListStore(url:ruleHome)!.compileContentRuleList(forIdentifier:"GiovanBundleFixture",encodedContentRuleList:noNetwork){ list,error in
      guard let list else {print("rule failure");exit(2)}
      self.rules=list
      self.seats=paths.map{Seat(try! String(contentsOfFile:$0,encoding:.utf8),list)}
      self.send(["ready":true])
    }
  }
  func send(_ data:[String:Any]){
    guard let bytes=try? JSONSerialization.data(withJSONObject:data), var s=String(data:bytes,encoding:.utf8) else{exit(3)}
    s.append("\n");FileHandle.standardOutput.write(Data(s.utf8))
  }
  func command(_ line:String) async {
    do {
      guard let d=try JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any],let op=d["op"] as? String,
          let number=d["seat"] as? Int,seats.indices.contains(number) else{throw NSError(domain:"bad input",code:2)}
      let s=seats[number]
      switch op {
      case "state":
        guard let state=d["state"] as? [String:Any] else{throw NSError(domain:"bad state",code:3)}
        try await s.wait("return !!window.fixture")
        let _=try await s.js("return window.fixture.update({state,ok})",["state":state,"ok":d["reply"] as? Bool ?? false])
        send(["ok":true])
      case "probe":
        try await s.wait("return !!window.fixture?.ready()")
        let evidence=try await s.js("""
          const r=await GiovanGame.ready();
          let parentBlocked=false,storageBlocked=false,networkBlocked=false;
          try{void parent.document.body}catch{parentBlocked=true}
          try{void localStorage.length}catch{storageBlocked=true}
          try{await fetch('https://offline-canary.invalid/probe')}catch{networkBlocked=true}
          return {seat:r.selfSeat,parentBlocked,storageBlocked,networkBlocked,origin:window.origin,
            native:typeof window.__TAURI__!=='undefined'||typeof window.__TAURI_INTERNALS__!=='undefined'||('ipc' in (window.webkit?.messageHandlers||{}))};
          """,child:true) ?? NSNull()
        send(["evidence":evidence])
      case "move":
        guard let col=d["column"] as? Int, (0...6).contains(col) else{throw NSError(domain:"bad column",code:3)}
        try await s.wait("const b=document.querySelector('#moves')?.children[\(col)];return Boolean(b&&!b.disabled)",child:true)
        let _=try await s.js("document.querySelector('#moves').children[column].click();return true",["column":col],child:true)
        try await s.wait("return Boolean(window.fixture.action())")
        send(["action":try await s.js("return window.fixture.action()") ?? NSNull()])
      case "result":
        guard let expected=d["label"] as? String,["你赢了","对手获胜"].contains(expected) else{throw NSError(domain:"bad label",code:3)}
        let quote=String(data:try JSONEncoder().encode(expected),encoding:.utf8)!
        try await s.wait("return document.querySelector('#state')?.textContent===\(quote)",child:true)
        send(["ok":true])
      case "navigate":
        let _=try? await s.js("location.href='https://offline-canary.invalid/never';return true",child:true)
        for _ in 0..<60 {
          if s.denied>0{break}
          try await Task.sleep(nanoseconds:50_000_000)
        }
        send(["denied":s.denied])
      default: throw NSError(domain:"unexpected op",code:3)
      }
    }catch{send(["error":String(describing:error)])}
  }
}
MainActor.assumeIsolated {
 let app=NSApplication.shared
 app.setActivationPolicy(.prohibited)
 let h=Harness()
 DispatchQueue.main.async { h.setup(dir:CommandLine.arguments[1],paths:Array(CommandLine.arguments[2...])) }
 DispatchQueue.global(qos:.userInitiated).async {
   while let line=readLine(){let wait=DispatchSemaphore(value:0);Task { @MainActor in await h.command(line);wait.signal() };wait.wait()}
   exit(0)
 }
 DispatchQueue.main.asyncAfter(deadline:.now()+160){exit(4)}
 app.run()
}
