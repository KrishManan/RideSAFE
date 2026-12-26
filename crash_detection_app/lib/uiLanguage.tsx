import AsyncStorage from "@react-native-async-storage/async-storage";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

export type UILanguage = "en" | "zh";

const STORAGE_KEY = "ridesafe_ui_language_v1";

const translations: Record<UILanguage, Record<string, string>> = {
  en: {
    "crash.title": "CRASH DETECTED",
    "crash.message": "Are you OK? If you don't respond, RideSAFE will contact your emergency number.",
    "crash.ok": "Yes, I'm OK",
    "crash.help": "No, get help",
    "crash.dismiss": "Dismiss (I'm OK)",

    "tab.home": "Home",
    "tab.device": "Device",
    "tab.emergency": "Emergency",
    "tab.debug": "Debug",

    "debug.title": "Debug Console",
    "debug.subtitle":
      "Internal logs from the RideSAFE crash engine and pilot-mode storage flow.",
    "debug.language": "UI Language",
    "debug.languageHelp": "Switch between English and Chinese.",
    "debug.english": "English",
    "debug.chinese": "Chinese",
    "debug.status": "Status",
    "debug.noDevice": "No device connected.",
    "debug.notCrashDevice": "Connected to {name} (not a RideSAFE crash device).",
    "debug.connected": "Connected to {name}.",
    "debug.scanning": "Scanning",
    "debug.yes": "Yes",
    "debug.no": "No",
    "debug.knownDevices": "Known devices",
    "debug.mode": "Mode",
    "debug.pilot": "Pilot",
    "debug.standard": "Standard",
    "debug.activeShift": "Active shift",
    "debug.none": "None",
    "debug.storedSummaries": "Stored shift summaries",
    "debug.logs": "Logs (newest first) - total {count}",
    "debug.noLogs":
      "No logs yet. Interact with the app to see BLE, crash, and pilot-mode storage activity here.",
    "debug.note":
      "Note: Logs are still kept only in memory, but pilot shift data is saved in AsyncStorage as it changes.",

    "home.title": "RideSAFE Crash Detection",
    "home.subtitle.pilot":
      "Pilot mode is active. Collect candidate events, review them, and export structured shift logs.",
    "home.subtitle.standard":
      "Monitor your helmet and auto-alert contacts in case of a crash.",
    "home.pilotMode": "Pilot Mode",
    "home.pilotDescription":
      "Emergency escalation is disabled while pilot mode is enabled. Start a shift to record candidate events locally.",
    "home.shift": "Shift",
    "home.shift.active": "Active",
    "home.shift.notStarted": "Not started",
    "home.unlabeledEvents": "Unlabeled events",
    "home.startShift": "Start Shift",
    "home.endShift": "End Shift",
    "home.reviewActiveShift": "Review Active Shift",
    "home.shiftHistory": "Shift History",
    "home.connectDeviceBeforeShift":
      "Connect a RideSAFE crash device before starting a pilot shift.",
    "home.recentCandidateEvents": "Recent Candidate Events",
    "home.noCandidateEvents": "No candidate events captured yet for this shift.",
    "home.maxAcceleration": "Max acceleration",
    "home.unavailable": "Unavailable",
    "home.deviceStatus": "Device Status",
    "home.connected": "Connected",
    "home.notConnected": "Not Connected",
    "home.connectedTo": "Connected to {name}",
    "home.ridesafeDevice": "RideSAFE Device",
    "home.noDevice": "No RideSAFE device currently connected over Bluetooth.",
    "home.battery": "Battery",
    "home.goToDevicePage": "Go to Device Page",
    "home.connect": "Connect",
    "home.emergencyContact": "Emergency Contact",
    "home.currentEmergencyNumber": "Current emergency number:",
    "home.editEmergencySettings": "Edit Operating Mode / Emergency Settings",
    "home.noEmergencyContact":
      "No emergency contact set. Configure it on the Emergency tab for standard mode.",
    "home.openEmergencySettings": "Open Emergency Settings",
    "home.liveAccelerationData": "Live Acceleration Data",
    "home.liveAccelerationSubtitle":
      "Showing the latest state payload from your RideSAFE helmet.",
    "home.noLiveData":
      "No live data available.\nConnect a RideSAFE device on the Device tab to see real-time acceleration values.",

    "device.title": "Device Status",
    "device.scanning": "Scanning...",
    "device.startScan": "Start Scan",
    "device.stopScan": "Stop Scan",
    "device.connectedDevice": "Connected Device",
    "device.none": "None",
    "device.type": "Type",
    "device.crashDevice": "RideSAFE Crash Detection Device",
    "device.genericDevice": "Generic BLE Device",
    "device.battery": "Battery",
    "device.disconnect": "Disconnect",
    "device.noConnectedDevice":
      "No device connected. Start a scan and tap a device below to connect.",
    "device.nearbyDevices": "Nearby Devices",
    "device.connected": "Connected",
    "device.unavailable": "Unavailable",
    "device.tapToConnect": "Tap to connect",
    "device.scanningHint": "Scanning... move your helmet/device near the phone.",
    "device.noDevices": "No devices found yet. Tap “Start Scan” to search.",
    "device.unnamed": "Unnamed device",

    "emergency.title": "Operating Mode",
    "emergency.subtitle":
      "Use standard mode for the current emergency-confirmation flow, or pilot mode for shift-based data collection and review.",
    "emergency.pilotMode": "Pilot Mode",
    "emergency.pilotDescription":
      "Disable emergency escalation and collect candidate events into labeled shift logs.",
    "emergency.currentMode": "Current mode: {mode}",
    "emergency.mode.pilot": "Pilot",
    "emergency.mode.standard": "Standard",
    "emergency.pilotActive":
      "Pilot mode is active. Incoming crash indications will be cataloged during an active shift and will not trigger SMS or calling.",
    "emergency.pilotLocked": "Pilot mode stays locked while a shift is active.",
    "emergency.deviceStatus": "Device Status",
    "emergency.noDevice": "No RideSAFE device connected.",
    "emergency.notCrashDevice":
      "Connected to {name}, but it is not a RideSAFE crash device.",
    "emergency.connectedTo": "Connected to {name}.",
    "emergency.phoneTitle": "Emergency Phone Number",
    "emergency.phoneHelp":
      "This number is used in standard mode if you do not respond to the crash alert in time.",
    "emergency.phonePlaceholder": "Enter emergency phone number",
    "emergency.phoneCountryCode": "Include country code if needed (e.g. +86..., +1...).",
    "emergency.smsTitle": "Emergency SMS Message",
    "emergency.smsHelp": "This text is pre-filled for emergency outreach in standard mode.",
    "emergency.smsPlaceholder": "Type the message to send in an emergency...",
    "emergency.smsLength": "Length: {count} characters",
    "emergency.footer":
      "Standard mode keeps the current crash confirmation, SMS, and calling behavior. Pilot mode keeps everything local-first for later review and JSON export.",
    "emergency.footerAndroid":
      "Make sure this app has Bluetooth, phone, and SMS permissions in system settings when testing standard mode.",

    "review.none": "No pilot shift selected.",
    "review.title": "Shift Review",
    "review.subtitle":
      "Review and label every candidate event from this shift. Unlabeled events stay highlighted until you finish.",
    "review.shiftStatus": "Shift Status",
    "review.status.active": "Active",
    "review.status.completed": "Completed",
    "review.status.pending": "Ended Pending Review",
    "review.started": "Started",
    "review.ended": "Ended",
    "review.stillActive": "Still active",
    "review.eventsSummary": "Events: {total} total, {unlabeled} unlabeled",
    "review.backHome": "Back to Home",
    "review.finish": "Finish Review",
    "review.endShift": "End Shift",
    "review.export": "Export JSON",
    "review.shiftHistory": "Shift History",
    "review.noEvents": "No candidate events were recorded for this shift.",
    "review.finishConfirmTitle": "Finish review with unlabeled events?",
    "review.finishConfirmBody":
      "{count} events are still unlabeled. You can finish anyway or go back and label them.",
    "review.keepReviewing": "Keep Reviewing",
    "review.finishAnyway": "Finish Anyway",
    "review.exportConfirmTitle": "Export with unlabeled events?",
    "review.exportConfirmBody":
      "{count} events are still unlabeled. You can export anyway or go back and label them first.",
    "review.exportAnyway": "Export Anyway",
    "review.exportComplete": "Export complete",
    "review.saved": "Saved {fileName}",
    "review.exportFailed": "Export failed",

    "shifts.title": "Shift History",
    "shifts.subtitle":
      "Completed and review-pending pilot shifts stay available here for later export and follow-up.",
    "shifts.none": "No completed or ended pilot shifts yet.",
    "shifts.started": "Started",
    "shifts.ended": "Ended",
    "shifts.na": "N/A",
    "shifts.eventsSummary": "Events: {total} total, {unlabeled} unlabeled",
    "shifts.lastExport": "Last export",
    "shifts.notExported": "Not exported yet",

    "event.candidate": "Candidate Event",
    "event.duplicate": "Duplicate?",
    "event.captured": "Captured",
    "event.maxAcceleration": "Maximum Acceleration",
    "event.firmwareCapture": "Firmware Capture Time",
    "event.data": "Candidate Event Data",
    "event.reason": "Reason",
    "event.triggerAccel": "Trigger accel",
    "event.triggerGyro": "Trigger gyro",
    "event.device": "Device",
    "event.firmware": "Firmware",
    "event.imuWindow": "IMU window",
    "event.imuSaved": "{samples} x {features} saved",
    "event.pending": "Pending / unavailable",
    "event.batterySnapshot": "Battery snapshot",
    "event.charging": "charging",
    "event.unavailable": "Unavailable",
    "event.label.unlabeled": "Unlabeled",
    "event.label.crash": "Crash",
    "event.label.unsure": "Unsure",
    "event.label.noCrash": "No Crash - {subtype}",

    "label.title": "Label",
    "label.crash": "Crash",
    "label.noCrash": "No Crash",
    "label.unsure": "Unsure",
    "label.clear": "Clear",
    "label.noCrashType": "No-Crash Type",
    "label.hardBrake": "Hard Brake",
    "label.potholeBump": "Pothole / Bump",
    "label.curbHit": "Curb Hit",
    "label.regularRiding": "Regular Riding Activity",
    "label.helmetHandling": "Handling the Helmet",
    "label.unknown": "Unknown",
  },
  zh: {
    "crash.title": "检测到碰撞",
    "crash.message": "你还好吗？如果你没有回应，RideSAFE 将联系你的紧急联系人。",
    "crash.ok": "我没事",
    "crash.help": "我需要帮助",
    "crash.dismiss": "关闭（我没事）",

    "tab.home": "首页",
    "tab.device": "设备",
    "tab.emergency": "紧急设置",
    "tab.debug": "调试",

    "debug.title": "调试控制台",
    "debug.subtitle": "来自 RideSAFE 碰撞引擎和试点模式存储流程的内部日志。",
    "debug.language": "界面语言",
    "debug.languageHelp": "在英文和中文之间切换。",
    "debug.english": "English",
    "debug.chinese": "中文",
    "debug.status": "状态",
    "debug.noDevice": "未连接设备。",
    "debug.notCrashDevice": "已连接到 {name}（不是 RideSAFE 碰撞检测设备）。",
    "debug.connected": "已连接到 {name}。",
    "debug.scanning": "扫描中",
    "debug.yes": "是",
    "debug.no": "否",
    "debug.knownDevices": "已知设备数",
    "debug.mode": "模式",
    "debug.pilot": "试点",
    "debug.standard": "标准",
    "debug.activeShift": "当前班次",
    "debug.none": "无",
    "debug.storedSummaries": "已保存班次摘要",
    "debug.logs": "日志（最新在前）- 共 {count} 条",
    "debug.noLogs": "暂无日志。与应用交互后，可在此查看蓝牙、碰撞和试点模式存储活动。",
    "debug.note": "注意：日志目前仅保存在内存中，但试点班次数据会在变化时保存到 AsyncStorage。",

    "home.title": "RideSAFE 碰撞检测",
    "home.subtitle.pilot": "试点模式已开启。采集候选事件、进行复核，并导出结构化班次日志。",
    "home.subtitle.standard": "监测头盔状态，并在发生碰撞时自动提醒紧急联系人。",
    "home.pilotMode": "试点模式",
    "home.pilotDescription": "启用试点模式后，将关闭紧急升级流程。开始一个班次以在本地记录候选事件。",
    "home.shift": "班次",
    "home.shift.active": "进行中",
    "home.shift.notStarted": "未开始",
    "home.unlabeledEvents": "未标注事件",
    "home.startShift": "开始班次",
    "home.endShift": "结束班次",
    "home.reviewActiveShift": "查看当前班次",
    "home.shiftHistory": "班次历史",
    "home.connectDeviceBeforeShift": "开始试点班次前，请先连接 RideSAFE 碰撞检测设备。",
    "home.recentCandidateEvents": "最近候选事件",
    "home.noCandidateEvents": "该班次尚未记录任何候选事件。",
    "home.maxAcceleration": "最大加速度",
    "home.unavailable": "不可用",
    "home.deviceStatus": "设备状态",
    "home.connected": "已连接",
    "home.notConnected": "未连接",
    "home.connectedTo": "已连接到 {name}",
    "home.ridesafeDevice": "RideSAFE 设备",
    "home.noDevice": "当前没有通过蓝牙连接 RideSAFE 设备。",
    "home.battery": "电量",
    "home.goToDevicePage": "前往设备页面",
    "home.connect": "连接",
    "home.emergencyContact": "紧急联系人",
    "home.currentEmergencyNumber": "当前紧急联系电话：",
    "home.editEmergencySettings": "编辑模式 / 紧急设置",
    "home.noEmergencyContact": "尚未设置紧急联系人。请在“紧急设置”页面中为标准模式进行配置。",
    "home.openEmergencySettings": "打开紧急设置",
    "home.liveAccelerationData": "实时加速度数据",
    "home.liveAccelerationSubtitle": "显示来自 RideSAFE 头盔的最新状态数据。",
    "home.noLiveData": "当前无实时数据。\n请在“设备”页面连接 RideSAFE 设备以查看实时加速度数据。",

    "device.title": "设备状态",
    "device.scanning": "扫描中……",
    "device.startScan": "开始扫描",
    "device.stopScan": "停止扫描",
    "device.connectedDevice": "已连接设备",
    "device.none": "无",
    "device.type": "类型",
    "device.crashDevice": "RideSAFE 碰撞检测设备",
    "device.genericDevice": "通用蓝牙设备",
    "device.battery": "电量",
    "device.disconnect": "断开连接",
    "device.noConnectedDevice": "当前没有连接设备。开始扫描并点击下方设备进行连接。",
    "device.nearbyDevices": "附近设备",
    "device.connected": "已连接",
    "device.unavailable": "不可用",
    "device.tapToConnect": "点击连接",
    "device.scanningHint": "扫描中……请将头盔 / 设备靠近手机。",
    "device.noDevices": "暂未发现设备。点击“开始扫描”进行搜索。",
    "device.unnamed": "未命名设备",

    "emergency.title": "运行模式",
    "emergency.subtitle": "标准模式用于当前的紧急确认流程；试点模式用于按班次进行数据采集和复核。",
    "emergency.pilotMode": "试点模式",
    "emergency.pilotDescription": "关闭紧急升级流程，并将候选事件采集到可标注的班次日志中。",
    "emergency.currentMode": "当前模式：{mode}",
    "emergency.mode.pilot": "试点模式",
    "emergency.mode.standard": "标准模式",
    "emergency.pilotActive": "试点模式已启用。班次进行期间收到的碰撞指示将被归档记录，不会触发短信或电话。",
    "emergency.pilotLocked": "班次进行期间，试点模式将保持锁定。",
    "emergency.deviceStatus": "设备状态",
    "emergency.noDevice": "未连接 RideSAFE 设备。",
    "emergency.notCrashDevice": "已连接到 {name}，但该设备不是 RideSAFE 碰撞检测设备。",
    "emergency.connectedTo": "已连接到 {name}。",
    "emergency.phoneTitle": "紧急联系电话",
    "emergency.phoneHelp": "在标准模式下，如果你未及时响应碰撞提醒，将使用此号码。",
    "emergency.phonePlaceholder": "输入紧急联系电话",
    "emergency.phoneCountryCode": "如有需要，请包含国家区号（例如 +86...、+1...）。",
    "emergency.smsTitle": "紧急短信内容",
    "emergency.smsHelp": "此文本会在标准模式下预填为紧急联系短信内容。",
    "emergency.smsPlaceholder": "输入紧急情况下要发送的消息……",
    "emergency.smsLength": "长度：{count} 个字符",
    "emergency.footer": "标准模式保留当前的碰撞确认、短信和拨号行为。试点模式采用本地优先，便于后续复核和 JSON 导出。",
    "emergency.footerAndroid": "测试标准模式时，请确保该应用在系统设置中拥有蓝牙、电话和短信权限。",

    "review.none": "未选择试点班次。",
    "review.title": "班次复核",
    "review.subtitle": "请复核并标注该班次中的每一个候选事件。未标注事件会持续高亮，直到你完成复核。",
    "review.shiftStatus": "班次状态",
    "review.status.active": "进行中",
    "review.status.completed": "已完成",
    "review.status.pending": "待复核",
    "review.started": "开始时间",
    "review.ended": "结束时间",
    "review.stillActive": "仍在进行中",
    "review.eventsSummary": "事件：共 {total} 条，未标注 {unlabeled} 条",
    "review.backHome": "返回首页",
    "review.finish": "完成复核",
    "review.endShift": "结束班次",
    "review.export": "导出 JSON",
    "review.shiftHistory": "班次历史",
    "review.noEvents": "该班次未记录到任何候选事件。",
    "review.finishConfirmTitle": "确定在仍有未标注事件的情况下完成复核吗？",
    "review.finishConfirmBody": "仍有 {count} 个事件未标注。你可以仍然完成复核，或者返回继续标注。",
    "review.keepReviewing": "继续复核",
    "review.finishAnyway": "仍然完成",
    "review.exportConfirmTitle": "确定在仍有未标注事件的情况下导出吗？",
    "review.exportConfirmBody": "仍有 {count} 个事件未标注。你可以仍然导出，或者返回先完成标注。",
    "review.exportAnyway": "仍然导出",
    "review.exportComplete": "导出完成",
    "review.saved": "已保存 {fileName}",
    "review.exportFailed": "导出失败",

    "shifts.title": "班次历史",
    "shifts.subtitle": "已完成和待复核的试点班次会保留在这里，便于后续导出和跟进。",
    "shifts.none": "目前还没有已完成或已结束的试点班次。",
    "shifts.started": "开始时间",
    "shifts.ended": "结束时间",
    "shifts.na": "不适用",
    "shifts.eventsSummary": "事件：共 {total} 条，未标注 {unlabeled} 条",
    "shifts.lastExport": "上次导出",
    "shifts.notExported": "尚未导出",

    "event.candidate": "候选事件",
    "event.duplicate": "可能重复",
    "event.captured": "捕获时间",
    "event.maxAcceleration": "最大加速度",
    "event.firmwareCapture": "固件捕获时间",
    "event.data": "候选事件数据",
    "event.reason": "原因",
    "event.triggerAccel": "触发加速度",
    "event.triggerGyro": "触发陀螺仪",
    "event.device": "设备",
    "event.firmware": "固件",
    "event.imuWindow": "IMU 窗口",
    "event.imuSaved": "已保存 {samples} x {features}",
    "event.pending": "待接收 / 不可用",
    "event.batterySnapshot": "电池快照",
    "event.charging": "充电中",
    "event.unavailable": "不可用",
    "event.label.unlabeled": "未标注",
    "event.label.crash": "碰撞",
    "event.label.unsure": "不确定",
    "event.label.noCrash": "非碰撞 - {subtype}",

    "label.title": "标注",
    "label.crash": "碰撞",
    "label.noCrash": "非碰撞",
    "label.unsure": "不确定",
    "label.clear": "清除",
    "label.noCrashType": "非碰撞类型",
    "label.hardBrake": "急刹车",
    "label.potholeBump": "坑洼 / 颠簸",
    "label.curbHit": "碰到路沿",
    "label.regularRiding": "正常骑行",
    "label.helmetHandling": "操作头盔",
    "label.unknown": "未知",
  },
};

type ContextValue = {
  uiLanguage: UILanguage;
  setUiLanguage: (language: UILanguage) => Promise<void>;
  t: (key: string, params?: Record<string, string | number>) => string;
};

const UILanguageContext = createContext<ContextValue | undefined>(undefined);

export async function loadUiLanguage(): Promise<UILanguage> {
  try {
    const saved = await AsyncStorage.getItem(STORAGE_KEY);
    return saved === "zh" ? "zh" : "en";
  } catch {
    return "en";
  }
}

export async function saveUiLanguage(language: UILanguage) {
  await AsyncStorage.setItem(STORAGE_KEY, language);
}

export function translate(
  language: UILanguage,
  key: string,
  params?: Record<string, string | number>
) {
  const template = translations[language][key] ?? translations.en[key] ?? key;
  if (!params) return template;

  return Object.entries(params).reduce(
    (value, [paramKey, paramValue]) =>
      value.replace(new RegExp(`\\{${paramKey}\\}`, "g"), String(paramValue)),
    template
  );
}

export function UILanguageProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [uiLanguage, setUiLanguageState] = useState<UILanguage>("en");

  useEffect(() => {
    void (async () => {
      const saved = await loadUiLanguage();
      setUiLanguageState(saved);
    })();
  }, []);

  const setUiLanguage = useCallback(async (language: UILanguage) => {
    setUiLanguageState(language);
    await saveUiLanguage(language);
  }, []);

  const value = useMemo(
    () => ({
      uiLanguage,
      setUiLanguage,
      t: (key: string, params?: Record<string, string | number>) =>
        translate(uiLanguage, key, params),
    }),
    [setUiLanguage, uiLanguage]
  );

  return (
    <UILanguageContext.Provider value={value}>
      {children}
    </UILanguageContext.Provider>
  );
}

export function useUiLanguage() {
  const context = useContext(UILanguageContext);
  if (!context) {
    throw new Error("useUiLanguage must be used within a UILanguageProvider");
  }
  return context;
}
