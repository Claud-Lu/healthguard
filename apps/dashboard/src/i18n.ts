export type Locale = 'en-US' | 'zh-CN';

export type MessageKey =
  | 'affectedUsers'
  | 'allPlatforms'
  | 'allTime'
  | 'appName'
  | 'appType'
  | 'applicationHealth'
  | 'cancel'
  | 'confirm'
  | 'create'
  | 'createApp'
  | 'currentAppKey'
  | 'dashboardHomeSubtitle'
  | 'dashboardIntroTitle'
  | 'dashboardIntroBody'
  | 'dashboardIntroPrivacy'
  | 'dashboardIntroPlatforms'
  | 'dashboardIntroDeploy'
  | 'dashboardIntroSdk'
  | 'projectWorkspace'
  | 'email'
  | 'emptyIssues'
  | 'emptyProjects'
  | 'errors'
  | 'events'
  | 'failedRequests'
  | 'groups'
  | 'healthScore'
  | 'healthStatus'
  | 'healthy'
  | 'inspectSubtitle'
  | 'invalidCredentials'
  | 'invalidEmail'
  | 'issueDetail'
  | 'issueHistory'
  | 'currentIssues'
  | 'archivedIssues'
  | 'allHistory'
  | 'archiveIssue'
  | 'reopenIssue'
  | 'archivedAt'
  | 'issues'
  | 'latestActivity'
  | 'language'
  | 'login'
  | 'logout'
  | 'networkError'
  | 'noData'
  | 'noIssueSelected'
  | 'openDetail'
  | 'password'
  | 'passwordHelp'
  | 'passwordTooShort'
  | 'platform'
  | 'timeRange'
  | 'lastDay'
  | 'lastWeek'
  | 'lastMonth'
  | 'customRange'
  | 'startDate'
  | 'endDate'
  | 'projectList'
  | 'projectDetail'
  | 'refresh'
  | 'register'
  | 'sdkIntegration'
  | 'selectProject'
  | 'emailAlreadyRegistered'
  | 'switchToLogin'
  | 'switchToRegister'
  | 'warning'
  | 'critical'
  | 'noMatchingIssues'
  | 'firstSeen'
  | 'lastSeen'
  | 'fixPrTracking'
  | 'fixPr'
  | 'noFixPrYet'
  | 'noFixPrHint'
  | 'fixPrPlaceholder'
  | 'saveFixPr'
  | 'clearFixPr'
  | 'fixPrFilterAll'
  | 'fixPrFilterLinked'
  | 'fixPrFilterMissing';

type Messages = Record<MessageKey, string>;

const messages: Record<Locale, Messages> = {
  'en-US': {
    affectedUsers: 'Affected Users',
    allPlatforms: 'All Platforms',
    allTime: 'All time',
    appName: 'App name',
    cancel: 'Cancel',
    confirm: 'Confirm',
    appType: 'App Type',
    applicationHealth: 'Application Health',
    create: 'Create',
    createApp: 'Create App',
    currentAppKey: 'Current App Key',
    dashboardHomeSubtitle: 'Errors, failed requests and health scores reflect current issues. Open a project for archives and full history.',
    dashboardIntroTitle: 'Self-hosted monitoring for H5 and mini-program apps',
    dashboardIntroBody: 'HealthGuard collects frontend errors, failed requests, breadcrumbs, and platform distribution in a private dashboard that can run on your own server.',
    dashboardIntroPrivacy: 'Private deployment',
    dashboardIntroPlatforms: 'H5 / Mini program / uni-app',
    dashboardIntroDeploy: 'Docker + PostgreSQL',
    dashboardIntroSdk: 'SDK-first integration',
    projectWorkspace: 'Project Workspace',
    email: 'Email',
    emptyIssues: 'No issues yet. Trigger an error from an integrated app, then refresh.',
    emptyProjects: 'No projects yet. Create one from the sidebar to get an app key.',
    errors: 'Errors',
    events: 'Events',
    failedRequests: 'Failed Requests',
    groups: 'groups',
    healthScore: 'Health',
    healthStatus: 'Status',
    healthy: 'Healthy',
    inspectSubtitle: 'Inspect captured errors, failed requests, and SDK setup for the selected app.',
    invalidCredentials: 'Email or password is incorrect.',
    invalidEmail: 'Please enter a valid email address.',
    issueDetail: 'Issue Detail',
    issueHistory: 'History',
    currentIssues: 'Current',
    archivedIssues: 'Archived',
    allHistory: 'All history',
    archiveIssue: 'Archive',
    reopenIssue: 'Reopen',
    archivedAt: 'Archived:',
    issues: 'Issues',
    latestActivity: 'Latest Activity',
    language: 'Language',
    login: 'Login',
    logout: 'Logout',
    networkError: 'Request failed. Please try again later.',
    noData: 'No data',
    noIssueSelected: 'Select an issue to inspect stack, breadcrumbs, and recent events.',
    openDetail: 'Open',
    password: 'Password',
    passwordHelp: 'At least 8 characters.',
    passwordTooShort: 'Password must be at least 8 characters.',
    platform: 'Platform',
    timeRange: 'Time',
    lastDay: '1 day',
    lastWeek: '1 week',
    lastMonth: '1 month',
    customRange: 'Custom',
    startDate: 'Start',
    endDate: 'End',
    projectList: 'Projects',
    projectDetail: 'Project Detail',
    refresh: 'Refresh',
    register: 'Register',
    sdkIntegration: 'SDK Integration',
    selectProject: 'Select Project',
    emailAlreadyRegistered: 'This email is already registered.',
    switchToLogin: 'Have an account? Login',
    switchToRegister: 'Need an account? Register',
    warning: 'Warning',
    critical: 'Critical',
    noMatchingIssues: 'No matching issues found',
    firstSeen: 'First:',
    lastSeen: 'Last:',
    fixPrTracking: 'Fix PR Tracking',
    fixPr: 'Fix PR',
    noFixPrYet: 'No fix PR links yet.',
    noFixPrHint: 'Paste the pull request URL in the issue detail to track the fix here.',
    fixPrPlaceholder: 'https://github.com/owner/repo/pull/123',
    saveFixPr: 'Save PR link',
    clearFixPr: 'Clear',
    fixPrFilterAll: 'All issues',
    fixPrFilterLinked: 'Has fix PR',
    fixPrFilterMissing: 'No fix PR'
  },
  'zh-CN': {
    affectedUsers: '影响用户',
    allPlatforms: '全部平台',
    allTime: '全部时间',
    appName: '项目名称',
    cancel: '取消',
    confirm: '确定',
    appType: '项目类型',
    applicationHealth: '应用健康度',
    create: '创建',
    createApp: '添加项目',
    currentAppKey: '当前 App Key',
    dashboardHomeSubtitle: '错误、失败请求和健康评分只统计当前问题。进入项目可查看已归档和全部历史。',
    dashboardIntroTitle: '开源、自托管的应用健康监控',
    dashboardIntroBody: 'HealthGuard 用私有化看板采集前端错误、失败请求、面包屑和多端平台分布，适合 H5、小程序与 uni-app 项目快速接入。',
    dashboardIntroPrivacy: '私有化部署',
    dashboardIntroPlatforms: 'H5 / 小程序 / uni-app',
    dashboardIntroDeploy: 'Docker + PostgreSQL',
    dashboardIntroSdk: 'SDK 优先接入',
    projectWorkspace: '项目工作区',
    email: '邮箱',
    emptyIssues: '暂无 Issue。请从已接入项目触发一次错误后刷新。',
    emptyProjects: '暂无项目。请先在左侧创建项目并生成 app key。',
    errors: '错误数',
    events: '事件数',
    failedRequests: '失败请求',
    groups: '组',
    healthScore: '健康度',
    healthStatus: '状态',
    healthy: '健康',
    inspectSubtitle: '查看所选项目采集到的错误、失败请求和 SDK 接入信息。',
    invalidCredentials: '邮箱或密码不正确。',
    invalidEmail: '请输入正确的邮箱地址。',
    issueDetail: 'Issue 详情',
    issueHistory: '历史错误',
    currentIssues: '当前问题',
    archivedIssues: '已归档',
    allHistory: '全部历史',
    archiveIssue: '归档',
    reopenIssue: '恢复',
    archivedAt: '归档:',
    issues: 'Issues',
    latestActivity: '最近活动',
    language: '语言',
    login: '登录',
    logout: '退出登录',
    networkError: '请求失败，请稍后重试。',
    noData: '暂无数据',
    noIssueSelected: '选择一个 Issue 后查看堆栈、面包屑和最近事件。',
    openDetail: '查看详情',
    password: '密码',
    passwordHelp: '至少 8 位。',
    passwordTooShort: '密码至少需要 8 位。',
    platform: '平台',
    timeRange: '时间',
    lastDay: '1 天',
    lastWeek: '1 周',
    lastMonth: '1 个月',
    customRange: '自定义',
    startDate: '开始',
    endDate: '结束',
    projectList: '项目列表',
    projectDetail: '项目详情',
    refresh: '刷新',
    register: '注册',
    sdkIntegration: 'SDK 接入',
    selectProject: '查看项目',
    emailAlreadyRegistered: '该邮箱已注册，请直接登录。',
    switchToLogin: '已有账号？去登录',
    switchToRegister: '没有账号？去注册',
    warning: '注意',
    critical: '异常',
    noMatchingIssues: '未找到匹配的 issue',
    firstSeen: '首次:',
    lastSeen: '最近:',
    fixPrTracking: '修复 PR 跟踪',
    fixPr: '修复 PR',
    noFixPrYet: '暂无修复 PR 链接。',
    noFixPrHint: '在 Issue 详情中粘贴修复 PR 地址，即可在这里跟踪修复进展。',
    fixPrPlaceholder: 'https://github.com/owner/repo/pull/123',
    saveFixPr: '保存 PR 链接',
    clearFixPr: '清除',
    fixPrFilterAll: '全部 Issue',
    fixPrFilterLinked: '有修复 PR',
    fixPrFilterMissing: '无修复 PR'
  }
};

export function getMessages(locale: Locale): Messages {
  return messages[locale];
}

export function defaultLocaleFromTimeZone(timeZone?: string): Locale {
  return ['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Hong_Kong', 'Asia/Macau', 'Asia/Taipei'].includes(timeZone ?? '')
    ? 'zh-CN'
    : 'en-US';
}

export function messageForErrorCode(code: string | undefined, locale: Locale): string {
  const localizedMessages = getMessages(locale);
  const errorKeys: Record<string, MessageKey> = {
    INVALID_EMAIL: 'invalidEmail',
    PASSWORD_TOO_SHORT: 'passwordTooShort',
    EMAIL_ALREADY_REGISTERED: 'emailAlreadyRegistered',
    INVALID_CREDENTIALS: 'invalidCredentials'
  };
  const key = code ? errorKeys[code] : undefined;

  return key ? localizedMessages[key] : localizedMessages.networkError;
}
