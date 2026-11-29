import React, { useEffect, useMemo, useCallback, useState, useRef } from 'react';
import type * as Notifications from 'expo-notifications';
import { ActivityIndicator, View, StyleSheet, Platform } from 'react-native';
import { useAppShortcutLaunch } from './src/hooks/useAppShortcutLaunch';
import { useLaunchLink } from './src/hooks/useLaunchLink';
import {
  NavigationContainer,
  DefaultTheme,
  DarkTheme,
  createNavigationContainerRef,
  getStateFromPath as defaultGetStateFromPath,
  type LinkingOptions,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createNativeBottomTabNavigator } from '@bottom-tabs/react-navigation';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { SwitcherOverlayHost, useSwitcherOverlayOpen } from './src/components/SwitcherOverlay';
import { ToastHost } from './src/components/ToastHost';
import { PortalHost } from './src/components/Portal';
import { SWITCHER_APP_RADIUS, SWITCHER_APP_SCALE_OUT, switcherProgress } from './src/navigation/switcherOverlay';
import { StatusBar } from 'expo-status-bar';
import * as Linking from 'expo-linking';
import * as ScreenOrientation from 'expo-screen-orientation';
import { holdSplash, hideSplash, isAppReady } from './src/services/splash';
import { notificationService } from './src/services/notifications';
import { haptics } from './src/services/haptics';
import { AppProvider, useApp } from './src/context/AppContext';
import { useEventAccess } from './src/hooks/useEventAccess';
import { LoginScreen } from './src/screens/LoginScreen';
import { EventHome } from './src/screens/EventHome';
import { RoleRestricted } from './src/components/RoleRestricted';
import { ScannerScreen } from './src/screens/ScannerScreen';

import { SearchScreen } from './src/screens/SearchScreen';
import { ParticipantDetailScreen } from './src/screens/ParticipantDetailScreen';
import { EventSwitcherScreen } from './src/components/EventSwitcher';
import { EventTicketScreen, TicketDetailScreen } from './src/screens/TicketDetailScreen';
import { TicketLinkScreen } from './src/screens/TicketLinkScreen';
import { useSwitcherEvents } from './src/hooks/useSwitcherEvents';
import { EventTicketContext } from './src/hooks/useEventTicket';
import { ticketForEvent } from './src/services/eventSwitcher';
import { ThemeProvider, overlayTokens, useTheme, useThemedStyles, withAlpha, type Theme } from './src/theme';
import type {
  MainTabParamList,
  OverviewStackParamList,
  PassStackParamList,
  PeopleStackParamList,
  RootStackParamList,
  ScannerStackParamList,
  TicketTabParamList,
  TravelStackParamList,
} from './src/types';
import * as Sentry from '@sentry/react-native';
import { scrubIdCheckBreadcrumb, scrubIdCheckEvent } from './src/services/idCheck/sentryScrub';
import { stripHttpBreadcrumbQuery } from './src/services/breadcrumbScrub';
import { fallbackToRegisteredRoute, limitLinkParams, preferOrganizerTabs } from './src/services/deepLinks';
import { ROOT_NAVIGATOR } from './src/navigation/routes';
import { linkingConfig } from './src/navigation/linking';
import { isKioskLocked } from './src/navigation/kioskLock';
import { lazyScreens } from './src/navigation/lazyScreens';
import { useSheetScreens } from './src/navigation/sheetScreens';
import { sheetStack } from './src/navigation/sheetStack';
import { SheetHost } from './src/components/SheetHost';

const REPLAY_ENABLED = Platform.OS === 'ios';

Sentry.init({
  dsn: 'https://6a7370567b34299ea8bb4ecf2aec3628@o4509680631087104.ingest.us.sentry.io/4510470752043008',

  // No IP addresses, cookies or user details: this app handles participant
  // personal data, so nothing identifying goes to Sentry by default.
  // https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: false,

  // Enable Logs
  enableLogs: true,

  // Enable Tracing
  tracesSampleRate: 0.2,

  // Session Replay only on iOS: on Android it costs startup time and memory
  // on the lower-end devices organizers scan with.
  replaysSessionSampleRate: REPLAY_ENABLED ? 0.1 : 0,
  replaysOnErrorSampleRate: REPLAY_ENABLED ? 1 : 0,
  // Replays must never show participant data, so masking is spelled out
  // here rather than left to the SDK's defaults. The feedback integration
  // isn't listed: the app shows no feedback UI, and the SDK adds it on demand
  // if one ever opens.
  integrations: REPLAY_ENABLED
    ? [
        Sentry.mobileReplayIntegration({
          maskAllText: true,
          maskAllImages: true,
          maskAllVectors: true,
        }),
      ]
    : [],

  // Keep anything logged during an on-device ID check out of Sentry, and
  // strip query strings (search terms) from HTTP breadcrumb URLs.
  beforeBreadcrumb: (breadcrumb) => {
    const scrubbed = scrubIdCheckBreadcrumb(breadcrumb);
    return scrubbed ? stripHttpBreadcrumbQuery(scrubbed) : null;
  },
  beforeSend: scrubIdCheckEvent,

  // uncomment the line below to enable Spotlight (https://spotlightjs.com)
  // spotlight: __DEV__,
});

// The splash stays up until the first real screen is ready (see
// AppNavigation), so a restored session opens straight onto its event.
holdSplash();

// Portrait is requested at runtime instead of android:screenOrientation in
// the manifest: Play flags the manifest attribute, and Android 16+ ignores
// this request on large screens (foldables/tablets rotate freely) while
// phones still hold portrait. iOS keeps its Info.plist orientation masks.
if (Platform.OS === 'android') {
  ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
}

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createNativeBottomTabNavigator<MainTabParamList>();
const OverviewStack = createNativeStackNavigator<OverviewStackParamList>();
const ScannerStack = createNativeStackNavigator<ScannerStackParamList>();
const PeopleStack = createNativeStackNavigator<PeopleStackParamList>();
const TravelStack = createNativeStackNavigator<TravelStackParamList>();
const PassStack = createNativeStackNavigator<PassStackParamList>();
const TicketStack = createNativeStackNavigator<TicketTabParamList>();

// Pushed screens draw their own back link and title (components/ui/Screen),
// so no stack shows a native header.
const STACK_OPTIONS = { headerShown: false } as const;
// Forms that create or compose open modally, with Cancel and Save in their bar.
const FORM_MODAL_OPTIONS = { presentation: 'modal' } as const;

function useNavigationTheme() {
  const { tokens, isDark } = useTheme();
  // Memoized: NavigationContainer re-renders the whole tree when `theme`
  // changes identity.
  return useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: tokens.bg,
        card: tokens.bg,
        border: tokens.div2,
        primary: tokens.accent,
      },
    };
  }, [tokens, isDark]);
}

// The two homes (an event's tabs, a pass) replace each other when switching
// events, behind the closing switcher. Android's default transition removed
// the old one first, flashing the window black before the new one faded in;
// an instant swap reads as the switcher revealing the new event.
const HOME_OPTIONS = { animation: 'none' } as const;

// Both native bars draw the app's heroicons (assets/tabs, made by bin/tab-icons):
// the outline icon at rest and the solid one when selected. The bars tint
// them with their active and inactive colours.
const tabIcon = (icon: number, selectedIcon: number) => ({ focused }: { focused: boolean }) =>
  focused ? selectedIcon : icon;

// Android-only bar styling. The Material 3 app theme (plugins/
// withAndroidBrandTheme.js) already gives the bar our surface, indicator and
// ripple colours, but only for the system scheme: it's resolved once when the
// bar is created, and an in-app light/dark override doesn't recreate it. So
// the colours that change between schemes still come from the active palette.
function useAndroidTabBarProps() {
  const { tokens } = useTheme();
  if (Platform.OS !== 'android') return {};
  return {
    // The native barTintColor is read from tabBarStyle.backgroundColor.
    tabBarStyle: { backgroundColor: tokens.bg },
    // Unset, the library falls back to android:textColorSecondary.
    tabBarInactiveTintColor: tokens.muted,
    // Translucent, so it reads on either surface.
    activeIndicatorColor: withAlpha(tokens.brand, 0.12),
    // The fade-through between tabs is our own (patches/react-native-bottom-tabs):
    // the library's platform Transition parked the outgoing tab in a
    // ViewOverlay, where React's updates crashed the draw.
  };
}

// Each tab is its own stack, so a pushed screen keeps the tab bar.
function OverviewTab() {
  return (
    <OverviewStack.Navigator screenOptions={STACK_OPTIONS}>
      <OverviewStack.Screen name="EventHome" component={EventHome} />
      <OverviewStack.Screen name="IncidentList" getComponent={lazyScreens.IncidentList} />
      <OverviewStack.Screen name="IncidentDetail" getComponent={lazyScreens.IncidentDetail} />
      <OverviewStack.Screen name="IncidentForm" getComponent={lazyScreens.IncidentForm} options={FORM_MODAL_OPTIONS} />
      <OverviewStack.Screen name="IncidentReport" getComponent={lazyScreens.IncidentReport} options={FORM_MODAL_OPTIONS} />
      <OverviewStack.Screen name="MessageList" getComponent={lazyScreens.MessageList} />
      <OverviewStack.Screen name="MessageDetail" getComponent={lazyScreens.MessageDetail} />
      <OverviewStack.Screen name="MessageCompose" getComponent={lazyScreens.MessageCompose} options={FORM_MODAL_OPTIONS} />
      {/* Over the composer: a pushed screen would go under its modal on iOS. */}
      <OverviewStack.Screen name="MessagePreview" getComponent={lazyScreens.MessagePreview} options={FORM_MODAL_OPTIONS} />
    </OverviewStack.Navigator>
  );
}

function ScannerTab() {
  return (
    <ScannerStack.Navigator screenOptions={STACK_OPTIONS}>
      <ScannerStack.Screen name="ScannerHome" component={ScannerScreen} />
      <ScannerStack.Screen name="ParticipantDetail" component={ParticipantDetailScreen} />
    </ScannerStack.Navigator>
  );
}

// People is the roster. A role without participant records keeps the tab but
// sees why it's empty, rather than the tab vanishing.
function PeopleHome() {
  const { canViewParticipantRecords } = useEventAccess();
  return canViewParticipantRecords ? <SearchScreen /> : <RoleRestricted fill />;
}

function PeopleTab() {
  return (
    <PeopleStack.Navigator screenOptions={STACK_OPTIONS}>
      <PeopleStack.Screen name="PeopleHome" component={PeopleHome} />
      <PeopleStack.Screen name="ParticipantDetail" component={ParticipantDetailScreen} />
    </PeopleStack.Navigator>
  );
}

function TravelTab() {
  return (
    <TravelStack.Navigator screenOptions={STACK_OPTIONS}>
      <TravelStack.Screen name="TravelHome" getComponent={lazyScreens.TravelCalendar} />
      <TravelStack.Screen name="ParticipantDetail" component={ParticipantDetailScreen} />
    </TravelStack.Navigator>
  );
}

/**
 * The attendee's stack: an event's pass as its home (the switcher resets to
 * it), and what the pass opens. A link or push into it without a pass open
 * (attend://messages, say) has the screen alone, over the switcher or tabs.
 */
function PassStackNavigator() {
  return (
    <PassStack.Navigator screenOptions={STACK_OPTIONS}>
      <PassStack.Screen
        name="TicketDetail"
        component={TicketDetailScreen}
        // As a home it replaces the last one in place (a switch, under the
        // switcher's own landing), as the Overview does: no push slide.
        options={({ route }) => (route.params.home ? { animation: 'none' } : {})}
      />
      <PassStack.Screen name="Inbox" getComponent={lazyScreens.Inbox} />
      <PassStack.Screen name="InboxMessage" getComponent={lazyScreens.InboxMessage} />
      <PassStack.Screen name="IncidentReport" getComponent={lazyScreens.IncidentReport} options={FORM_MODAL_OPTIONS} />
    </PassStack.Navigator>
  );
}

/**
 * An organizer's own pass for the event they're running, when they also hold
 * a ticket for it (a volunteer who registered, or a global admin attending).
 * It brings the attendee screens the pass opens: on this event the switcher
 * lands on the tabs, so there's no attendee stack to reach them from.
 */
function TicketTab() {
  return (
    <TicketStack.Navigator screenOptions={STACK_OPTIONS}>
      <TicketStack.Screen name="EventTicket" component={EventTicketScreen} />
      <TicketStack.Screen name="Inbox" getComponent={lazyScreens.Inbox} />
      <TicketStack.Screen name="InboxMessage" getComponent={lazyScreens.InboxMessage} />
      <TicketStack.Screen name="IncidentReport" getComponent={lazyScreens.IncidentReport} options={FORM_MODAL_OPTIONS} />
    </TicketStack.Navigator>
  );
}

function MainTabs() {
  // Every organizer gets Overview, Scan and People; Travel only shows for an
  // event that runs travel, and Ticket only for one they hold a ticket for.
  // That's five at most, the native bars' limit (Android's refuses a sixth;
  // iOS folds extras into More).
  const { showTravel } = useEventAccess();
  const { state } = useApp();
  const { tickets } = useSwitcherEvents();
  const eventTicket = ticketForEvent(tickets, state.currentEvent?.id);
  const { tokens } = useTheme();
  const androidTabBarProps = useAndroidTabBarProps();

  return (
    <EventTicketContext.Provider value={eventTicket}>
      <Tab.Navigator
        tabBarActiveTintColor={tokens.accent}
        {...androidTabBarProps}
        // A tick when a tap switches tabs; reselecting the current tab (which
        // scrolls it to the top) stays silent.
        screenListeners={({ navigation }) => ({
          tabPress: () => {
            if (!navigation.isFocused()) haptics.selection();
          },
        })}
      >
        <Tab.Screen
          name="Overview"
          component={OverviewTab}
          options={{
            tabBarLabel: 'Overview',
            tabBarIcon: tabIcon(require('./assets/tabs/overview.svg'), require('./assets/tabs/overview-selected.svg')),
          }}
        />
        <Tab.Screen
          name="Scanner"
          component={ScannerTab}
          options={{
            tabBarLabel: 'Scan',
            tabBarIcon: tabIcon(require('./assets/tabs/scan.svg'), require('./assets/tabs/scan-selected.svg')),
          }}
        />
        <Tab.Screen
          name="Search"
          component={PeopleTab}
          options={{
            tabBarLabel: 'People',
            tabBarIcon: tabIcon(require('./assets/tabs/people.svg'), require('./assets/tabs/people-selected.svg')),
          }}
        />
        {showTravel ? (
          <Tab.Screen
            name="Travel"
            component={TravelTab}
            options={{
              tabBarLabel: 'Travel',
              tabBarIcon: tabIcon(require('./assets/tabs/travel.svg'), require('./assets/tabs/travel-selected.svg')),
            }}
          />
        ) : null}
        {eventTicket ? (
          <Tab.Screen
            name="Ticket"
            component={TicketTab}
            options={{
              tabBarLabel: 'Ticket',
              tabBarIcon: tabIcon(require('./assets/tabs/ticket.svg'), require('./assets/tabs/ticket-selected.svg')),
            }}
          />
        ) : null}
      </Tab.Navigator>
    </EventTicketContext.Provider>
  );
}

// The dev UI gallery (attend://ui-gallery). The condition is folded at build
// time, so unless the build sets EXPO_PUBLIC_UI_GALLERY=1 this is null and the
// gallery isn't bundled.
const getUiGallery = process.env.EXPO_PUBLIC_UI_GALLERY === '1'
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- deferred on purpose
  ? () => require('./src/screens/dev/UiGallery').UiGallery
  : null;

function RootNavigator() {
  const { state } = useApp();
  const { tokens } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const sheetScreens = useSheetScreens();
  const isAuthenticated = state.auth.isAuthenticated;

  // Signing out closes any drawer still open (Android's aren't routes).
  useEffect(() => {
    if (!isAuthenticated) sheetStack.clear();
  }, [isAuthenticated]);

  if (state.auth.isLoading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={tokens.accent} />
      </View>
    );
  }

  const user = state.auth.user;
  // Organizers (global admins or anyone with a staff role) get the event
  // tabs. Everyone has the attendee stack: it's a participant's home, and an
  // organizer reaches the events they attend through it from the switcher
  // (the participant flag can lag a new registration, so it isn't gated).
  const isOrganizer = !!(user?.is_organizer ?? user?.global_admin);
  const uiGallery = getUiGallery ? (
    <Stack.Screen name="UiGallery" getComponent={getUiGallery} />
  ) : null;
  const sheetRoutes = sheetScreens.map((sheet) => (
    <Stack.Screen
      key={sheet.name}
      name={sheet.name}
      getComponent={sheet.getComponent}
      options={sheet.options}
    />
  ));

  return (
    <Stack.Navigator
      id={ROOT_NAVIGATOR}
      // A fresh navigator for each session, so the first screen below is
      // chosen as it begins (a navigator reads it only when it mounts).
      key={isAuthenticated ? 'signed-in' : 'signed-out'}
      screenOptions={{ headerShown: false }}
      // A launch reopens the event an organizer last had open (restored
      // with the session, before it shows as signed in); signing in, or
      // nothing to reopen, lands on the switcher. Signed out, the stack's
      // only screen is the sign-in, and naming one it lacks would throw.
      initialRouteName={
        !isAuthenticated ? undefined : isOrganizer && state.currentEvent ? 'Main' : 'EventSwitcher'
      }
    >
      {state.auth.isAuthenticated ? (
        <>
          {/* The home switcher. Picking an event resets the root to its home. */}
          <Stack.Screen name="EventSwitcher" component={EventSwitcherScreen} options={HOME_OPTIONS} />
          {isOrganizer && <Stack.Screen name="Main" component={MainTabs} options={HOME_OPTIONS} />}
          <Stack.Screen name="ParticipantMain" component={PassStackNavigator} options={HOME_OPTIONS} />
          <Stack.Screen name="TicketLink" component={TicketLinkScreen} options={HOME_OPTIONS} />
          {user?.global_admin ? (
            <Stack.Screen
              name="IdCheck"
              getComponent={lazyScreens.IdCheck}
              options={{ presentation: 'fullScreenModal' }}
            />
          ) : null}
          <Stack.Screen
            name="Kiosk"
            getComponent={lazyScreens.Kiosk}
            options={{
              presentation: 'fullScreenModal',
              gestureEnabled: false,
              animation: 'fade',
            }}
          />
          {/* Form sheets: the account sheet and every picker (navigation/sheets). */}
          {sheetRoutes}
          {uiGallery}
        </>
      ) : (
        <>
          <Stack.Screen name="Login" component={LoginScreen} />
          {/* The gallery works signed out, with its sheets. */}
          {uiGallery}
          {uiGallery ? sheetRoutes : null}
        </>
      )}
    </Stack.Navigator>
  );
}

const navigationRef = createNavigationContainerRef<RootStackParamList>();

const rootRouteNames = () =>
  navigationRef.isReady() ? navigationRef.getRootState()?.routeNames : undefined;

// The routes each mounted root navigator registers (Main's tabs: Travel only
// for an event with travel).
const childRouteNames = () => {
  if (!navigationRef.isReady()) return {};
  const names: Record<string, string[]> = {};
  for (const route of navigationRef.getRootState()?.routes ?? []) {
    if (route.state && 'routeNames' in route.state && route.state.routeNames) {
      names[route.name] = [...route.state.routeNames];
    }
  }
  return names;
};

const linking: LinkingOptions<RootStackParamList> = {
  prefixes: [Linking.createURL('/'), 'attend://'],
  config: linkingConfig,
  // Kiosk mode takes no links: navigating would dismiss it without the PIN.
  // This also covers home screen shortcuts, which are re-opened as links.
  filter: () => !isKioskLocked(),
  // A link that launched the app waits for the session (useLaunchLink): read
  // now, while it loads, it would meet only the sign-in screen and be dropped.
  getInitialURL: () => null,
  // Scan and People live in Main (organizers only), and Travel only for an
  // event with travel; a link to a route this user doesn't have opens their
  // home instead of doing nothing.
  getStateFromPath: (path, options) => {
    const routeNames = rootRouteNames();
    return preferOrganizerTabs(
      fallbackToRegisteredRoute(
        limitLinkParams(defaultGetStateFromPath(path, options)),
        routeNames,
        childRouteNames()
      ),
      routeNames
    );
  },
};

// Only genuine attend:// deep links count. A loose substring check also
// matched the Expo dev client's launch URL, which contains the app slug
// ("attend-scanner") and fired before the navigator mounted.
const isScannerLink = (url: string) => /^attend:\/\/(--\/)?scan(ner)?(\/|\?|$)/.test(url);

export default Sentry.wrap(function App() {
  return (
    // Gesture handler's root: the event banner's pull-to-switch needs it.
    <GestureHandlerRootView style={rootStyles.gestureRoot}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <ThemeProvider>
            <AppProvider>
              <AppNavigation />
            </AppProvider>
          </ThemeProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
});

function AppNavigation() {
  const { state } = useApp();
  const [navigationReady, setNavigationReady] = useState(false);

  // iOS home screen quick actions (Android shortcuts arrive as plain links).
  // Held until auth has loaded, the user is signed in and the navigator is
  // mounted: on a cold start RootNavigator first shows the auth spinner, and
  // a link opened then would be consumed and dropped.
  const routingReady = navigationReady && !state.auth.isLoading && state.auth.isAuthenticated;
  useAppShortcutLaunch(routingReady);
  useLaunchLink(routingReady);
  const handledPushRef = useRef<string | null>(null);

  // Tapping an organizer-message push opens that message in the inbox (it
  // carries the message id); an older payload without one opens the
  // switcher, which lists the user's tickets. Taps that arrive before the app can
  // route (a cold start, still signing in) are left as the "last response"
  // and picked up by the effect below once it can (or once the user
  // has signed in).
  const openPush = useCallback((response: Notifications.NotificationResponse) => {
    if (!routingReady || !navigationRef.isReady()) return;
    const key = `${response.notification.request.identifier}:${response.notification.date}`;
    if (handledPushRef.current === key) return;
    handledPushRef.current = key;
    notificationService.clearLastNotificationResponse();

    const data = response.notification.request.content.data as { type?: string; message_id?: string } | undefined;
    if (data?.type !== 'message' || isKioskLocked()) return;
    if (data.message_id) {
      // Over the pass when one is open, else above the switcher.
      navigationRef.navigate('ParticipantMain', {
        screen: 'InboxMessage',
        params: { messageId: data.message_id },
      });
    } else {
      navigationRef.navigate('EventSwitcher');
    }
  }, [routingReady]);

  useEffect(() => {
    const last = notificationService.getLastNotificationResponse();
    if (last) openPush(last);
    const subscription = notificationService.addNotificationResponseListener(openPush);
    return () => subscription.remove();
  }, [openPush]);

  const appReady = isAppReady({ authLoading: state.auth.isLoading, navigationReady });
  useEffect(() => {
    if (appReady) hideSplash();
  }, [appReady]);

  useEffect(() => {
    const openScanner = (url?: string | null) => {
      if (!url || !isScannerLink(url) || !navigationRef.isReady() || isKioskLocked()) return;
      // A participant-only user has no Scanner; the linking config's
      // fallback already sends them home.
      if (!rootRouteNames()?.includes('Main')) return;
      // Navigate to scanner tab when tapping Live Activity
      navigationRef.navigate('Main', { screen: 'Scanner' });
    };

    // A link that launched the app arrives here too, re-opened by useLaunchLink.
    const subscription = Linking.addEventListener('url', (event) => openScanner(event.url));

    return () => {
      subscription.remove();
    };
  }, []);

  return (
    <ThemedNavigationContainer onReady={() => setNavigationReady(true)}>
      <RootNavigator />
    </ThemedNavigationContainer>
  );
}

function ThemedNavigationContainer({
  onReady,
  children,
}: {
  onReady: () => void;
  children: React.ReactNode;
}) {
  const theme = useNavigationTheme();

  return (
    <NavigationContainer ref={navigationRef} theme={theme} linking={linking} onReady={onReady}>
      {/* "auto" tracks the system appearance, so the clock and icons stay
          readable against whichever background the scheme paints. */}
      <StatusBar style="auto" />
      <AppUnderOverlay>{children}</AppUnderOverlay>
      <SwitcherOverlayHost />
      <PortalHost />
      <SheetHost />
      <ToastHost />
    </NavigationContainer>
  );
}

const makeStyles = ({ tokens }: Theme) => StyleSheet.create({
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: tokens.bg,
  },
});

/** The app, hidden from screen readers while the event switcher covers it. */
function AppUnderOverlay({ children }: { children: React.ReactNode }) {
  const overlayOpen = useSwitcherOverlayOpen();
  // Scales out behind the event switcher as it opens, following it.
  const scaled = useAnimatedStyle(() => {
    const p = Math.min(1, Math.max(0, switcherProgress.value));
    return {
      transform: [{ scale: 1 - SWITCHER_APP_SCALE_OUT * p }],
      borderRadius: SWITCHER_APP_RADIUS * p,
    };
  });
  return (
    <Animated.View
      style={[rootStyles.fill, rootStyles.scaled, scaled]}
      importantForAccessibility={overlayOpen ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={overlayOpen}
    >
      {children}
    </Animated.View>
  );
}

const rootStyles = StyleSheet.create({
  // Black around the app as it scales out behind the event switcher.
  gestureRoot: { flex: 1, backgroundColor: overlayTokens.cameraStage },
  scaled: { overflow: 'hidden' },
  fill: { flex: 1 },
});
