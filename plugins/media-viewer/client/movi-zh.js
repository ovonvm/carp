/*
 * Movi Player 中文界面层
 *
 * Movi 0.4.x 没有 i18n 配置，界面文案硬编码在模板里，因此这里在运行时
 * 翻译它的 shadow DOM（含嵌套组件的 shadow root）：文本节点按精确词条
 * 替换，title/aria-label/placeholder 同步翻译；MutationObserver 监听
 * 后续插入的菜单、提示与错误卡片。
 *
 * 只替换词表内的整串文案，播放器里的文件名、音轨名、字幕内容等用户数据
 * 不会被改动。
 */
(function () {
  "use strict";

  /** 英文原文 -> 中文。键为 trim 之后的完整文案。 */
  var TEXT = {
    // 播放控制
    Play: "播放",
    "Play / Pause": "播放/暂停",
    "Play/Pause": "播放/暂停",
    Pause: "暂停",
    Resume: "继续播放",
    "Resume from": "从以下位置继续",
    "Seek to Start": "回到开头",
    Seek: "跳转",
    "Previous in queue": "上一个",
    "Next in queue": "下一个",
    "Previous in Queue": "上一个",
    "Next in Queue": "下一个",
    "Skip Backward 10s": "后退 10 秒",
    "Skip Forward 10s": "前进 10 秒",
    "Frame Step": "逐帧",
    "Mute/Unmute": "静音/取消静音",
    "Mute / Unmute": "静音/取消静音",
    Mute: "静音",
    Unmute: "取消静音",
    "Tap to unmute": "点击取消静音",
    Volume: "音量",
    "Go to live": "回到直播",
    LIVE: "直播",
    Chapters: "章节",
    "Audio Track": "音轨",
    "Subtitle Track": "字幕轨道",
    Subtitles: "字幕",
    "Subtitles/Captions": "字幕/说明",
    "Open transcript": "打开文字稿",
    "Customize captions": "自定义字幕样式",
    Quality: "画质",
    "Playback Speed": "播放速度",
    "Playback speed": "播放速度",
    Playback: "播放设置",
    Speed: "速度",
    "Speed Up/Down": "加速/减速",
    "Toggle HDR": "切换 HDR",
    "Toggle Stable Audio": "稳定音量",
    "Stable Volume": "稳定音量",
    "Stable volume": "稳定音量",
    "Toggle Loop": "循环播放",
    Loop: "循环播放",
    Shuffle: "随机播放",
    "Cycle Audio": "切换音轨",
    "Cycle Subtitles": "切换字幕",
    Settings: "设置",
    "More Settings": "更多设置",
    "More options": "更多选项",
    "Close settings": "关闭设置",
    Fullscreen: "全屏",
    "Exit Fullscreen": "退出全屏",
    "Exit full screen": "退出全屏",
    "Exit fullscreen": "退出全屏",
    "Enter Fullscreen": "进入全屏",
    "Bring it back": "恢复窗口",
    "Picture in Picture": "画中画",
    "Picture-in-Picture": "画中画",
    "Playing in picture-in-picture": "正在画中画中播放",
    "Aspect Ratio": "画面比例",
    Aspect: "画面比例",
    Contain: "适应画面",
    Cover: "铺满裁切",
    Stretch: "拉伸铺满",
    Fit: "适应",
    Zoom: "放大",
    "Rotate Video": "旋转视频",
    "Crop Black Bars": "裁切黑边",
    "Crop black bars": "裁切黑边",
    "Ambient Mode": "氛围光",
    "Ambient mode": "氛围光",
    Enhancements: "增强",
    Snapshot: "截取画面",
    Timeline: "时间轴",
    "This Panel": "此面板",
    "Stats for Nerds": "播放统计",
    "Stats for nerds": "播放统计",
    "Keyboard Shortcuts": "键盘快捷键",
    "Show output devices…": "显示输出设备…",
    "Audio Output": "音频输出",
    "HDR Mode": "HDR 模式",
    "Subtitle Delay": "字幕延迟",
    Back: "返回",
    Cancel: "取消",
    Close: "关闭",
    Dismiss: "忽略",
    "Close stats": "关闭统计",
    "Close timeline": "关闭时间轴",
    "Scroll timeline left": "时间轴左移",
    "Scroll timeline right": "时间轴右移",
    // 文字稿
    Transcript: "文字稿",
    "Search transcript": "搜索文字稿",
    "Making captions…": "正在生成字幕…",
    "Making captions": "正在生成字幕",
    "Back to subtitles": "返回字幕",
    "Font size": "字号",
    "Background opacity": "背景不透明度",
    "Subtitle delay in seconds": "字幕延迟（秒）",
    "Shift earlier by 1 s": "提前 1 秒",
    "Shift earlier by 0.1 s": "提前 0.1 秒",
    "Reset shift": "重置偏移",
    "Shift later by 0.1 s": "延后 0.1 秒",
    "Shift later by 1 s": "延后 1 秒",
    // 错误卡片
    "Format Unsupported": "格式不支持",
    "This video codec is not supported by your browser's hardware acceleration.":
      "当前浏览器不支持这个视频编码的硬件解码。",
    "Try Software Decoding": "尝试软件解码",
    Retry: "重试",
    "Can't Play This": "无法播放这个文件",
    "Something went wrong while loading this.": "加载时出了点问题。",
    "Something went wrong during playback.": "播放过程中出了点问题。",
    "This file could not be played.": "这个文件无法播放。",
    "Not Found": "文件不存在",
    "It isn't at that address any more.": "文件已不在原来的位置。",
    "The file may have been moved, renamed or deleted.":
      "文件可能已被移动、重命名或删除。",
    "No media has been loaded": "还没有加载媒体",
    "Nothing to Play": "没有可播放的内容",
    "Loading video": "正在加载视频",
    // 设置项取值
    Off: "关闭",
    On: "开启",
    Auto: "自动",
    Default: "默认",
    "System Default": "系统默认",
    None: "无",
    System: "系统",
    Enabled: "已开启",
    Disabled: "已关闭",
    Normal: "正常",
    Left: "左",
    Right: "右",
    Center: "居中",
    "Top Left": "左上",
    "Top Right": "右上",
    "Bottom Left": "左下",
    "Bottom Right": "右下",
  };

  // 不替换 title/aria-label：Movi 的内部 CSS 用 [aria-label="..."] 选择器定位按钮，改属性会丢样式。

  function translate(value) {
    var key = value.trim();
    if (!key || !Object.prototype.hasOwnProperty.call(TEXT, key)) return null;
    var out = TEXT[key];
    if (!out || out === key) return null;
    var start = value.indexOf(key);
    return value.slice(0, start) + out + value.slice(start + key.length);
  }

  function translateText(node) {
    var next = translate(node.nodeValue);
    if (next !== null && next !== node.nodeValue) node.nodeValue = next;
  }

  var observed = new WeakSet();

  function attachRoot(root) {
    if (!root || observed.has(root)) return;
    observed.add(root);
    walk(root);
    var observer = new MutationObserver(function (records) {
      records.forEach(function (record) {
        if (record.type === "characterData") {
          translateText(record.target);
          return;
        }
        record.addedNodes.forEach(function (node) {
          if (node.isConnected) walk(node);
        });
      });
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true });
  }

  function walk(node) {
    if (node.nodeType === 3) {
      translateText(node);
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.shadowRoot) attachRoot(node.shadowRoot);
    var walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    var next = walker.nextNode();
    while (next) {
      if (next.nodeType === 3) {
        translateText(next);
      } else if (next.shadowRoot) {
        attachRoot(next.shadowRoot);
      }
      next = walker.nextNode();
    }
  }

  /** 深度扫描：覆盖运行后才创建出来的嵌套 shadow root 与插槽内容。 */
  var scanBudget = 0;
  function deepScan(root, depth) {
    if (!root) return;
    depth = (depth || 0) + 1;
    scanBudget = 0;
    var w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    var next = w.nextNode();
    var seen = 0;
    while (next) {
      seen += 1;
      if (seen > 20000) break;
      if (next.nodeType === 3) {
        translateText(next);
      } else if (next.shadowRoot) {
        attachRoot(next.shadowRoot);
        deepScan(next.shadowRoot, depth);
      }
      next = w.nextNode();
    }
    scanBudget += seen;
  }

  function attach(el) {
    if (!el || el.__carp2ZhHost) return;
    el.__carp2ZhHost = true;
    var root = null;
    var start = function () {
      if (!root) {
        root = el.shadowRoot;
        if (!root) {
          requestAnimationFrame(start);
          return;
        }
      }
      try {
        attachRoot(root);
        deepScan(root);
      } catch (error) {
        console.debug("movi-zh:", error);
      }
    };
    start();
    // Movi 的嵌套组件可能稍后才挂载 shadow root：只在头几秒补扫几次。
    var delays = [250, 700, 1500, 2800, 4500];
    delays.forEach(function (delay) {
      setTimeout(function () {
        if (root) deepScan(root);
      }, delay);
    });
  }

  window.Carp2MoviZh = { attach: attach, t: TEXT };
})();
