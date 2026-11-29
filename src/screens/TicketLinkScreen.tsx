import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { isTicketActivityRunning } from '../../modules/activity-controller/src';
import { resetRoot } from '../navigation/rootNavigation';
import { passHomeState } from '../navigation/routes';
import { ticketActivityTicket } from '../services/ticketActivity';
import { useTheme } from '../theme';

/**
 * Where attend://my-tickets lands: the pinned pass on the Lock Screen and the
 * My tickets shortcut open it. It opens the pinned ticket's pass as the home,
 * or the event switcher (which lists the user's tickets) when no pass is
 * pinned. It shows nothing itself while it looks.
 */
export function TicketLinkScreen() {
  const navigation = useNavigation();
  const { tokens } = useTheme();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const ticket = isTicketActivityRunning() ? await ticketActivityTicket.get() : null;
      if (cancelled) return;
      resetRoot(navigation, ticket ? passHomeState(ticket) : { index: 0, routes: [{ name: 'EventSwitcher' }] });
    })();
    return () => {
      cancelled = true;
    };
  }, [navigation]);

  return <View style={[styles.fill, { backgroundColor: tokens.bg }]} />;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
