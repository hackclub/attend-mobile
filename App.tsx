import React, { useRef, useEffect, useMemo, useCallback } from 'react';
import { ActivityIndicator, View, StyleSheet, Platform } from 'react-native';
import { NavigationContainer, DefaultTheme, DarkTheme, NavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createNativeBottomTabNavigator } from '@bottom-tabs/react-navigation';
import type { AppleIcon } from 'react-native-bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as Linking from 'expo-linking';
import * as ScreenOrientation from 'expo-screen-orientation';
import * as SplashScreen from 'expo-splash-screen';
import { notificationService } from './src/services/notifications';
import { AppProvider, useAuthState } from './src/context/AppContext';
import { useEventAccess } from './src/hooks/useEventAccess';
import { WidgetSync } from './src/hooks/useWidgetSync';
import { ThemeProvider, useTheme, useThemedStyles, type ThemeColors } from './src/theme';
import type { RootStackParamList, MainTabParamList } from './src/types';
import * as Sentry from '@sentry/react-native';
import { scrubIdCheckBreadcrumb, scrubIdCheckEvent } from './src/services/idCheck/sentryScrub';

Sentry.init({
  dsn: 'https://6a7370567b34299ea8bb4ecf2aec3628@o4509680631087104.ingest.us.sentry.io/4510470752043008',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: true,

  // Enable Tracing
  tracesSampleRate: 0.2,

  // Configure Session Replay
  replaysSessionSampleRate: 0.1,
  replaysOnErrorSampleRate: 1,
  integrations: [Sentry.mobileReplayIntegration(), Sentry.feedbackIntegration()],

  // Keep anything logged during an on-device ID check out of Sentry.
  beforeBreadcrumb: scrubIdCheckBreadcrumb,
  beforeSend: scrubIdCheckEvent,

  // uncomment the line below to enable Spotlight (https://spotlightjs.com)
  // spotlight: __DEV__,
});

// Portrait is requested at runtime instead of android:screenOrientation in
// the manifest: Play flags the manifest attribute, and Android 16+ ignores
// this request on large screens (foldables/tablets rotate freely) while
// phones still hold portrait. iOS keeps its Info.plist orientation masks.
if (Platform.OS === 'android') {
  ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
}

// The native splash stays up until the first real screen has mounted, so a
// launch is one cut from splash to content instead of splash, spinner, content.
// Asked for here, at module scope, so it is in place before the first render.
SplashScreen.preventAutoHideAsync().catch(() => {});
try {
  SplashScreen.setOptions({ duration: 250, fade: true });
} catch {
  // Cosmetic only: without it the splash cuts instead of fading.
}

let splashHidden = false;
function hideSplash() {
  if (splashHidden) return;
  splashHidden = true;
  try {
    SplashScreen.hide();
  } catch {
    // Nothing to hide (already gone, or no native module in this runtime).
  }
}

// The splash must never be what someone is stuck looking at. Restoring a
// session only reads the device, so anything this slow is a fault or a wait
// the spinner should explain instead (a locked keychain, a first sign-in
// check on a bad connection).
const SPLASH_SAFETY_TIMEOUT_MS = 4_000;
setTimeout(hideSplash, SPLASH_SAFETY_TIMEOUT_MS);

// Screens load on first use. A static import would evaluate every screen and
// all it pulls in (camera, NFC, the ID-check crypto, message composer, ...)
// before the first frame; `getComponent` with an inline require leaves each
// module untouched until React Navigation first renders that screen. The
// require is synchronous, so there is no loading state and nothing to suspend.
/* eslint-disable @typescript-eslint/no-require-imports */
const screens = {
  Login: () =>
    (require('./src/screens/LoginScreen') as typeof import('./src/screens/LoginScreen')).LoginScreen,
  Events: () =>
    (require('./src/screens/EventListScreen') as typeof import('./src/screens/EventListScreen')).EventListScreen,
  Scanner: () =>
    (require('./src/screens/ScannerScreen') as typeof import('./src/screens/ScannerScreen')).ScannerScreen,
  Search: () =>
    (require('./src/screens/SearchScreen') as typeof import('./src/screens/SearchScreen')).SearchScreen,
  Travel: () =>
    (require('./src/screens/TravelCalendarScreen') as typeof import('./src/screens/TravelCalendarScreen')).TravelCalendarScreen,
  ParticipantMain: () =>
    (require('./src/screens/MyTicketsScreen') as typeof import('./src/screens/MyTicketsScreen')).MyTicketsScreen,
  TicketDetail: () =>
    (require('./src/screens/TicketDetailScreen') as typeof import('./src/screens/TicketDetailScreen')).TicketDetailScreen,
  ParticipantDetail: () =>
    (require('./src/screens/ParticipantDetailScreen') as typeof import('./src/screens/ParticipantDetailScreen')).ParticipantDetailScreen,
  IncidentList: () =>
    (require('./src/screens/IncidentListScreen') as typeof import('./src/screens/IncidentListScreen')).IncidentListScreen,
  IncidentDetail: () =>
    (require('./src/screens/IncidentDetailScreen') as typeof import('./src/screens/IncidentDetailScreen')).IncidentDetailScreen,
  IncidentForm: () =>
    (require('./src/screens/IncidentFormScreen') as typeof import('./src/screens/IncidentFormScreen')).IncidentFormScreen,
  IncidentReport: () =>
    (require('./src/screens/IncidentReportScreen') as typeof import('./src/screens/IncidentReportScreen')).IncidentReportScreen,
  MessageList: () =>
    (require('./src/screens/MessageListScreen') as typeof import('./src/screens/MessageListScreen')).MessageListScreen,
  MessageDetail: () =>
    (require('./src/screens/MessageDetailScreen') as typeof import('./src/screens/MessageDetailScreen')).MessageDetailScreen,
  MessageCompose: () =>
    (require('./src/screens/MessageComposeScreen') as typeof import('./src/screens/MessageComposeScreen')).MessageComposeScreen,
  MessagePreview: () =>
    (require('./src/screens/MessagePreviewScreen') as typeof import('./src/screens/MessagePreviewScreen')).MessagePreviewScreen,
  Inbox: () =>
    (require('./src/screens/InboxScreen') as typeof import('./src/screens/InboxScreen')).InboxScreen,
  InboxMessage: () =>
    (require('./src/screens/InboxMessageScreen') as typeof import('./src/screens/InboxMessageScreen')).InboxMessageScreen,
  IdCheck: () =>
    (require('./src/screens/IdCheckScreen') as typeof import('./src/screens/IdCheckScreen')).IdCheckScreen,
  ReaderMonitor: () =>
    (require('./src/screens/ReaderMonitorScreen') as typeof import('./src/screens/ReaderMonitorScreen')).ReaderMonitorScreen,
  ReaderSetup: () =>
    (require('./src/screens/ReaderSetupScreen') as typeof import('./src/screens/ReaderSetupScreen')).ReaderSetupScreen,
  Readers: () =>
    (require('./src/screens/ReadersScreen') as typeof import('./src/screens/ReadersScreen')).ReadersScreen,
  ReaderPair: () =>
    (require('./src/screens/ReaderPairScreen') as typeof import('./src/screens/ReaderPairScreen')).ReaderPairScreen,
  ReaderDetail: () =>
    (require('./src/screens/ReaderDetailScreen') as typeof import('./src/screens/ReaderDetailScreen')).ReaderDetailScreen,
  KioskSetup: () =>
    (require('./src/screens/KioskSetupScreen') as typeof import('./src/screens/KioskSetupScreen')).KioskSetupScreen,
  Kiosk: () =>
    (require('./src/screens/KioskScreen') as typeof import('./src/screens/KioskScreen')).KioskScreen,
};
/* eslint-enable @typescript-eslint/no-require-imports */

// The scanner is where an organizer goes next, and where a slow first open
// costs most. Once the first screen is up and the JS thread is idle, load its
// module so opening the tab doesn't pay for it.
function useWarmScanner() {
  useEffect(() => {
    const handle = requestIdleCallback(() => {
      screens.Scanner();
    }, { timeout: 3_000 });
    return () => cancelIdleCallback(handle);
  }, []);
}

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createNativeBottomTabNavigator<MainTabParamList>();

function useNavigationTheme() {
  const { colors, isDark } = useTheme();
  // Memoized: NavigationContainer re-renders the whole tree when `theme`
  // changes identity.
  return useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.background,
        card: isDark ? 'rgba(21,30,46,0.8)' : 'rgba(255,255,255,0.8)',
        border: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)',
        primary: colors.text.accent,
      },
    };
  }, [colors, isDark]);
}

// iOS renders SF Symbols in the native (liquid glass) tab bar; Android's
// Material bottom bar can't use SF Symbols, so it gets bundled SVG sources,
// tinted by the bar's active/inactive colors.
const tabIcon = (sfSymbol: AppleIcon['sfSymbol'], androidSource: number) => () =>
  Platform.OS === 'ios' ? ({ sfSymbol } satisfies AppleIcon) : androidSource;

// Android-only bar styling: the Material bar's own theming doesn't track our
// palette, so we paint it from the active scheme's surface color.
function useAndroidTabBarProps() {
  const { colors } = useTheme();
  if (Platform.OS !== 'android') return {};
  return {
    // The native barTintColor is read from tabBarStyle.backgroundColor;
    // without it the bar paints the theme's colorPrimary (near-black).
    tabBarStyle: { backgroundColor: colors.surface },
    tabBarInactiveTintColor: colors.gray[500],
    activeIndicatorColor: `${colors.red}1F`,
    rippleColor: `${colors.red}22`,
  };
}

function MainTabs() {
  // A role without participant records gets no Search tab at all: the roster,
  // the search box, and every participant link behind it would only 403. An
  // event that doesn't run travel gets no Travel tab.
  const { canViewParticipantRecords, showTravel } = useEventAccess();
  const { colors } = useTheme();
  const androidTabBarProps = useAndroidTabBarProps();
  useWarmScanner();

  return (
    <Tab.Navigator
      tabBarActiveTintColor={colors.text.accent}
      {...androidTabBarProps}
    >
      <Tab.Screen
        name="Events"
        getComponent={screens.Events}
        options={{
          tabBarLabel: 'Events',
          tabBarIcon: tabIcon('calendar', require('./assets/tabs/calendar.svg')),
        }}
      />
      <Tab.Screen
        name="Scanner"
        getComponent={screens.Scanner}
        options={{
          tabBarLabel: 'Scan',
          tabBarIcon: tabIcon('qrcode.viewfinder', require('./assets/tabs/scan.svg')),
        }}
      />
      {canViewParticipantRecords ? (
        <Tab.Screen
          name="Search"
          getComponent={screens.Search}
          options={{
            tabBarLabel: 'Search',
            tabBarIcon: tabIcon('magnifyingglass', require('./assets/tabs/search.svg')),
          }}
        />
      ) : null}
      {showTravel ? (
        <Tab.Screen
          name="Travel"
          getComponent={screens.Travel}
          options={{
            tabBarLabel: 'Travel',
            tabBarIcon: tabIcon('airplane', require('./assets/tabs/travel.svg')),
          }}
        />
      ) : null}
    </Tab.Navigator>
  );
}

// The pushed paper-world screens share the participant page's header: a
// translucent blurred bar on iOS, the surface color on Android.
function useStackHeaderOptions() {
  const { colors, isDark } = useTheme();
  return useCallback(
    (title: string) => ({
      headerShown: true,
      headerTitle: title,
      headerBackTitle: 'Back',
      headerTintColor: colors.text.accent,
      headerTransparent: Platform.OS === 'ios',
      headerBlurEffect: isDark ? ('dark' as const) : ('light' as const),
      headerStyle: {
        backgroundColor: Platform.OS === 'ios' ? 'transparent' : colors.surface,
      },
    }),
    [colors, isDark]
  );
}

function RootNavigator() {
  // Only who is signed in. Reading the whole app state here would re-render
  // the navigator, and every screen option with it, on each scan.
  const auth = useAuthState();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const header = useStackHeaderOptions();

  if (auth.isLoading) {
    // Normally hidden behind the native splash. Seen only if restoring the
    // session outlasts the splash's safety timeout.
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={colors.text.accent} />
      </View>
    );
  }

  const user = auth.user;
  // Organizers (global admins or anyone with a staff role) get the scanner
  // experience. Everyone else lands on their tickets. A user who is both a
  // participant and an organizer defaults to the scanner app but can reach
  // their tickets from the Events header.
  const isOrganizer = !!(user?.is_organizer ?? user?.global_admin);
  const isParticipant = !!user?.is_participant;
  const showParticipant = isParticipant || !isOrganizer;

  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      {auth.isAuthenticated ? (
        <>
          {isOrganizer && <Stack.Screen name="Main" component={MainTabs} />}
          {showParticipant && (
            <Stack.Screen name="ParticipantMain" getComponent={screens.ParticipantMain} />
          )}
          <Stack.Screen name="TicketDetail" getComponent={screens.TicketDetail} />
          <Stack.Screen name="ParticipantDetail" getComponent={screens.ParticipantDetail} options={header('Participant')} />
          <Stack.Screen name="IncidentList" getComponent={screens.IncidentList} options={header('Incidents')} />
          <Stack.Screen name="IncidentDetail" getComponent={screens.IncidentDetail} options={header('Incident details')} />
          <Stack.Screen name="IncidentForm" getComponent={screens.IncidentForm} options={header('New incident')} />
          <Stack.Screen name="IncidentReport" getComponent={screens.IncidentReport} options={header('Report an incident')} />
          <Stack.Screen name="MessageList" getComponent={screens.MessageList} options={header('Messages')} />
          <Stack.Screen name="MessageDetail" getComponent={screens.MessageDetail} options={header('Message')} />
          <Stack.Screen name="MessageCompose" getComponent={screens.MessageCompose} options={header('Compose message')} />
          <Stack.Screen name="MessagePreview" getComponent={screens.MessagePreview} options={header('Preview & send')} />
          <Stack.Screen name="Inbox" getComponent={screens.Inbox} options={header('Messages')} />
          <Stack.Screen name="InboxMessage" getComponent={screens.InboxMessage} options={header('Message')} />
          <Stack.Screen name="ReaderMonitor" getComponent={screens.ReaderMonitor} options={header('Reader monitor')} />
          <Stack.Screen name="ReaderSetup" getComponent={screens.ReaderSetup} options={header('Reader setup')} />
          <Stack.Screen name="Readers" getComponent={screens.Readers} options={header('Readers')} />
          <Stack.Screen name="ReaderPair" getComponent={screens.ReaderPair} options={header('Pair a reader')} />
          <Stack.Screen name="ReaderDetail" getComponent={screens.ReaderDetail} options={header('Reader')} />
          {user?.global_admin ? (
            <Stack.Screen
              name="IdCheck"
              getComponent={screens.IdCheck}
              options={{ presentation: 'modal', gestureEnabled: false }}
            />
          ) : null}
          <Stack.Screen
            name="KioskSetup"
            getComponent={screens.KioskSetup}
            options={{ presentation: 'modal' }}
          />
          <Stack.Screen
            name="Kiosk"
            getComponent={screens.Kiosk}
            options={{
              presentation: 'fullScreenModal',
              gestureEnabled: false,
              animation: 'fade',
            }}
          />
        </>
      ) : (
        <Stack.Screen name="Login" getComponent={screens.Login} />
      )}
    </Stack.Navigator>
  );
}

const linking = {
  prefixes: [Linking.createURL('/'), 'attend://'],
  config: {
    screens: {
      Main: {
        screens: {
          Scanner: 'scanner',
          Events: 'events',
          Search: 'search',
          Travel: 'travel',
        },
      },
      ParticipantMain: 'my-tickets',
      ParticipantDetail: 'participant/:id',
      IncidentList: 'incidents',
      IncidentReport: 'incident',
      MessageList: 'event-messages',
      Inbox: 'messages',
      InboxMessage: 'messages/:messageId',
    },
  },
};

export default Sentry.wrap(function App() {
  const navigationRef = useRef<NavigationContainerRef<RootStackParamList>>(null);

  useEffect(() => {
    // Only genuine attend:// deep links count. A loose substring check also
    // matched the Expo dev client's launch URL, which contains the app slug
    // ("attend-scanner") and fired before the navigator mounted.
    const isScannerLink = (url: string) =>
      /^attend:\/\/(--\/)?scanner/.test(url);

    const openScanner = (url?: string | null) => {
      if (url && isScannerLink(url) && navigationRef.current?.isReady()) {
        // Navigate to scanner tab when tapping Live Activity
        navigationRef.current.navigate('Main', { screen: 'Scanner' } as any);
      }
    };

    const subscription = Linking.addEventListener('url', (event) => openScanner(event.url));

    // Handle initial URL (app opened from Live Activity)
    Linking.getInitialURL().then(openScanner);

    // Tapping an organizer-message push opens that message in the inbox
    // (it carries the message id); an older payload without one opens the
    // participant's tickets as before.
    const notifSub = notificationService.addNotificationResponseListener((response) => {
      const data = response.notification.request.content.data as { type?: string; message_id?: string } | undefined;
      if (data?.type !== 'message' || !navigationRef.current) return;
      if (data.message_id) {
        navigationRef.current.navigate('InboxMessage', { messageId: data.message_id });
      } else {
        navigationRef.current.navigate('ParticipantMain' as any);
      }
    });

    return () => {
      subscription.remove();
      notifSub.remove();
    };
  }, []);

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AppProvider>
          {/* Renders nothing: keeps the home-screen widgets in step with the app. */}
          <WidgetSync />
          <ThemedNavigationContainer navigationRef={navigationRef}>
            <RootNavigator />
          </ThemedNavigationContainer>
        </AppProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
});

// Called once, when the first navigator has mounted: by then the session has
// been restored and the first real screen is in the tree. One more frame lets
// that screen reach the display before the splash lifts.
function onNavigationReady() {
  requestAnimationFrame(hideSplash);
}

function ThemedNavigationContainer({
  navigationRef,
  children,
}: {
  navigationRef: React.RefObject<NavigationContainerRef<RootStackParamList> | null>;
  children: React.ReactNode;
}) {
  const theme = useNavigationTheme();

  return (
    <NavigationContainer ref={navigationRef} theme={theme} linking={linking} onReady={onNavigationReady}>
      {/* "auto" tracks the system appearance, so the clock and icons stay
          readable against whichever background the scheme paints. */}
      <StatusBar style="auto" />
      {children}
    </NavigationContainer>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.background,
  },
});
