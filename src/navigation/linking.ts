import type { LinkingOptions, PathConfigMap } from '@react-navigation/native';
import type {
  OverviewStackParamList,
  PassStackParamList,
  PeopleStackParamList,
  RootStackParamList,
} from '../types';

// A link deep into a stack keeps the stack's first screen under it to go
// back to. (React Navigation can't infer the nested route names for
// initialRouteName through our param lists, so it's checked here instead.)
const withInitialRoute = <ParamList extends object>(
  initialRouteName: keyof ParamList & string,
  config: { screens: PathConfigMap<ParamList> }
) => ({ ...config, initialRouteName }) as { screens: PathConfigMap<ParamList> };

/**
 * attend:// paths. Each path names one screen, so a screen held by more than
 * one stack is linked in one place (see preferOrganizerTabs in
 * services/deepLinks for where an organizer's link opens instead).
 */
export const linkingConfig: LinkingOptions<RootStackParamList>['config'] = {
  screens: {
    Main: {
      screens: {
        // attend://scan and attend://people are app shortcuts (attend://tickets
        // below is the third); the older paths keep working.
        Overview: withInitialRoute<OverviewStackParamList>('EventHome', {
          screens: {
            EventHome: { path: 'overview', alias: ['events'] },
            IncidentList: 'incidents',
            IncidentDetail: 'incidents/:incidentId',
            MessageList: 'event-messages',
            MessageDetail: 'event-messages/:messageId',
          },
        }),
        Scanner: { screens: { ScannerHome: { path: 'scanner', alias: ['scan'] } } },
        Search: withInitialRoute<PeopleStackParamList>('PeopleHome', {
          screens: {
            PeopleHome: { path: 'search', alias: ['people'] },
            ParticipantDetail: 'participant/:id',
          },
        }),
        Travel: { screens: { TravelHome: 'travel' } },
      },
    },
    // No pass goes under these (a link can't say which): they open over
    // whatever is showing, the switcher or a pass.
    ParticipantMain: {
      screens: {
        // Shared with the Overview stack; preferOrganizerTabs opens an
        // organizer's link there.
        IncidentReport: 'incident',
        Inbox: 'messages',
        InboxMessage: 'messages/:messageId',
      },
    } satisfies { screens: PathConfigMap<PassStackParamList> },
    // The pass pinned to the Lock Screen opens attend://my-tickets, and the
    // My tickets shortcut attend://tickets: the pinned pass, else the switcher.
    TicketLink: { path: 'my-tickets', alias: ['tickets'] },
    // The dev UI gallery, only in builds made with EXPO_PUBLIC_UI_GALLERY=1.
    ...(process.env.EXPO_PUBLIC_UI_GALLERY === '1' ? { UiGallery: 'ui-gallery' } : {}),
  },
};
