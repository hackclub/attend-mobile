import React, { useState, useCallback, useMemo, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  FlatList,
  TouchableOpacity,
  Keyboard,
  ActivityIndicator,
  RefreshControl,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useEventAccess } from '../hooks/useEventAccess';
import { useParticipants } from '../hooks/useParticipants';
import { useParticipantViews } from '../hooks/useParticipantViews';
import { useResponsiveLayout } from '../hooks/useResponsiveLayout';
import { useValueWhileFocused } from '../hooks/useValueWhileFocused';
import { ParticipantRow } from '../components/ParticipantRow';
import { SplitView } from '../components/SplitView';
import { FilterSheet } from '../components/FilterSheet';
import { ParticipantDetailContent } from './ParticipantDetailContent';
import { api } from '../services/api';
import { useTheme, useThemedStyles, type ThemeColors } from '../theme';
import { ScreenHeader, SearchField, useUiStyles } from '../components/ui';
import {
  applyFilters,
  applySort,
  fieldIsAvailable,
  getField,
  getSortField,
  ruleIsComplete,
  operatorNeedsValue,
  OPERATOR_LABELS,
  type FilterContext,
  type SavedView,
} from '../services/participantFilters';
import type { RootStackParamList, Participant, ScanContext } from '../types';

type NavigationProp = NativeStackNavigationProp<RootStackParamList>;

const participantKey = (item: Participant, index: number) =>
  item.participant_id || item.participant_event_id || `item-${index}`;

export function SearchScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const navigation = useNavigation<NavigationProp>();
  const { useSplitView } = useResponsiveLayout();
  const { canViewParticipantRecords, roleLabel } = useEventAccess();
  const {
    searchSoon,
    clearSearch,
    searchQuery,
    searchResults,
    isSearching,
    currentEvent,
    activeParticipants: liveActiveParticipants,
    isRefreshing,
    refresh,
  } = useParticipants();
  // The roster changes with every scan, and this tab stays mounted behind the
  // scanner. Filtering, sorting and counting it waits until the tab is shown.
  const activeParticipants = useValueWhileFocused(liveActiveParticipants);
  const {
    rules,
    setRules,
    conjunction,
    setConjunction,
    sort,
    setSort,
    savedViews,
    allViews,
    activeViewId,
    applyView,
    saveView,
    deleteView,
  } = useParticipantViews(currentEvent?.id);
  const [inputValue, setInputValue] = useState('');
  const [scanContexts, setScanContexts] = useState<ScanContext[]>([]);
  const [isFilterSheetVisible, setIsFilterSheetVisible] = useState(false);
  const [selectedParticipant, setSelectedParticipant] = useState<Participant | null>(null);

  useEffect(() => {
    setSelectedParticipant(null);
  }, [currentEvent?.id]);

  // Load scan contexts when event changes (used for the "Scanned At" filter field)
  useEffect(() => {
    async function loadContexts() {
      if (!currentEvent) {
        setScanContexts([]);
        return;
      }

      try {
        const contexts = await api.getScanContexts(currentEvent.id);
        setScanContexts(contexts);
      } catch (error) {
        console.error('Failed to load scan contexts:', error);
        setScanContexts([]);
      }
    }

    loadContexts();
  }, [currentEvent?.id]);

  // The field follows every keystroke; the request waits for a pause.
  const handleSearch = useCallback((text: string) => {
    setInputValue(text);
    if (text.length === 0) {
      clearSearch();
    } else {
      searchSoon(text);
    }
  }, [searchSoon, clearSearch]);

  const handleClear = useCallback(() => {
    setInputValue('');
    clearSearch();
    Keyboard.dismiss();
  }, [clearSearch]);

  const handleParticipantPress = useCallback((participant: Participant) => {
    if (useSplitView) {
      setSelectedParticipant(participant);
    } else {
      navigation.navigate('ParticipantDetail', { participant });
    }
  }, [useSplitView, navigation]);

  const selectedId = useSplitView ? selectedParticipant?.participant_event_id ?? null : null;
  const renderParticipant = useCallback(({ item }: { item: Participant }) => (
    <ParticipantRow
      participant={item}
      onPress={handleParticipantPress}
      selected={selectedId !== null && selectedId === item.participant_event_id}
    />
  ), [handleParticipantPress, selectedId]);

  // Browsing shows only people who are still attending. Server search results
  // can still surface withdrawn registrations, which the row flags with a badge.
  const baseParticipants = searchResults ?? activeParticipants;

  // Options (status, diet, etc.) derive from the full active roster, not the current search subset
  const filterContext = useMemo<FilterContext>(
    () => ({ scanContexts, participants: activeParticipants }),
    [scanContexts, activeParticipants],
  );

  const activeRules = useMemo(() => rules.filter(ruleIsComplete), [rules]);

  // A saved filter on a field this role isn't sent matches nobody,
  // which mustn't read as "nobody has this".
  const unavailableField = useMemo(
    () => activeRules
      .map(rule => getField(rule.field))
      .find(field => field && !fieldIsAvailable(field, filterContext)),
    [activeRules, filterContext],
  );

  // Match the old behavior: filtering to checked-in sorts newest check-in first unless
  // the user picked an explicit sort
  const effectiveSort = useMemo(() => {
    if (sort) return sort;
    const filtersToCheckedIn = activeRules.some(
      r => r.field === 'checked_in' && r.operator === 'is_true',
    );
    return filtersToCheckedIn ? { field: 'checked_in_at', direction: 'desc' as const } : null;
  }, [sort, activeRules]);

  const filteredParticipants = useMemo(
    () => applySort(applyFilters(baseParticipants, rules, conjunction, filterContext), effectiveSort),
    [baseParticipants, rules, conjunction, effectiveSort, filterContext],
  );

  const viewCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const view of allViews) {
      counts[view.id] = applyFilters(baseParticipants, view.rules, view.conjunction, filterContext).length;
    }
    return counts;
  }, [allViews, baseParticipants, filterContext]);

  const handleViewPress = useCallback(
    (view: SavedView) => {
      applyView(view);
    },
    [applyView],
  );

  const removeRule = useCallback(
    (ruleId: string) => {
      setRules(rules.filter(r => r.id !== ruleId));
    },
    [rules, setRules],
  );

  if (!currentEvent) {
    return (
      <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
        <View style={styles.centered}>
          <Text style={styles.emptyTitle}>No Event Selected</Text>
          <Text style={styles.emptyText}>
            Please select an event from the Events tab.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  // The tab is hidden for these roles, but a deep link (attend://search) or a
  // stale navigation state can still land here. Explain it rather than showing
  // an empty roster that pull-to-refresh will never fill.
  if (!canViewParticipantRecords) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <ScreenHeader title="Participants" subtitle={currentEvent.name} />
        <View style={styles.centered}>
          <Ionicons name="lock-closed-outline" size={42} color={colors.gray[400]} />
          <Text style={styles.emptyTitle}>Participant records unavailable</Text>
          <Text style={styles.emptyText}>
            {roleLabel
              ? `Your role on this event (${roleLabel}) doesn't include participant records.`
              : "Your role on this event doesn't include participant records."}
          </Text>
          <Text style={styles.emptyText}>
            You can still scan attendees in and use the travel calendar.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const hasActiveFilters = activeRules.length > 0 || sort !== null;

  const sidebar = (
    <View style={styles.container}>
      <ScreenHeader title="Participants" subtitle={currentEvent.name} />

      <SearchField
        value={inputValue}
        onChangeText={handleSearch}
        onClear={handleClear}
        placeholder="Search by name or email"
      />

      <View style={styles.filtersContainer}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filtersScroll}>
          {allViews.map(view => (
            <ViewChip
              key={view.id}
              label={view.name}
              count={viewCounts[view.id] ?? 0}
              isActive={activeViewId === view.id}
              isSaved={savedViews.some(v => v.id === view.id)}
              onPress={() => handleViewPress(view)}
            />
          ))}
        </ScrollView>

        <View style={styles.filterSpacer} />

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filtersScroll}>
          <TouchableOpacity
            style={[styles.toolButton, hasActiveFilters && styles.toolButtonActive]}
            onPress={() => setIsFilterSheetVisible(true)}
          >
            <Ionicons
              name="funnel-outline"
              size={15}
              color={hasActiveFilters ? colors.red : colors.text.secondary}
            />
            <Text style={[styles.toolButtonText, hasActiveFilters && styles.toolButtonTextActive]}>
              Filter{activeRules.length > 0 ? ` · ${activeRules.length}` : ''}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.toolButton, sort && styles.toolButtonActive]}
            onPress={() => setIsFilterSheetVisible(true)}
          >
            <Ionicons
              name="swap-vertical"
              size={15}
              color={sort ? colors.red : colors.text.secondary}
            />
            <Text style={[styles.toolButtonText, sort && styles.toolButtonTextActive]}>
              {sort
                ? `${getSortField(sort.field)?.label ?? 'Sort'} ${sort.direction === 'asc' ? '↑' : '↓'}`
                : 'Sort'}
            </Text>
          </TouchableOpacity>

          {activeRules.map(rule => {
            const field = getField(rule.field);
            if (!field) return null;
            const valueLabel = operatorNeedsValue(rule.operator)
              ? field.getOptions?.(filterContext).find(o => o.value === rule.value)?.label ?? rule.value
              : null;
            return (
              <TouchableOpacity
                key={rule.id}
                style={styles.ruleChip}
                onPress={() => removeRule(rule.id)}
              >
                <Text style={styles.ruleChipText} numberOfLines={1}>
                  {field.label} {OPERATOR_LABELS[rule.operator]}
                  {valueLabel ? ` ${valueLabel}` : ''}
                </Text>
                <Ionicons name="close" size={14} color={colors.text.accent} />
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {isSearching && (
        <View style={styles.loadingContainer}>
          <ActivityIndicator color={colors.text.accent} />
        </View>
      )}

      <FlatList
        data={filteredParticipants}
        renderItem={renderParticipant}
        keyExtractor={participantKey}
        extraData={selectedId}
        // A roster runs to hundreds of rows: mount a screenful, and keep five
        // screens' worth around the viewport rather than the default ten.
        initialNumToRender={12}
        windowSize={11}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={refresh}
            tintColor={colors.text.accent}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            {searchQuery.length >= 2 ? (
              <>
                <Text style={styles.emptyTitle}>No Results</Text>
                <Text style={styles.emptyText}>
                  No participants found matching &quot;{searchQuery}&quot;
                </Text>
              </>
            ) : searchQuery.length > 0 ? (
              <Text style={styles.emptyText}>
                Type at least 2 characters to search
              </Text>
            ) : activeRules.length > 0 ? (
              <>
                <Text style={styles.emptyTitle}>No Participants</Text>
                <Text style={styles.emptyText}>
                  {unavailableField
                    ? `Your role on this event doesn't include "${unavailableField.label}", so it can't be used to filter.`
                    : 'No participants match the current filters'}
                </Text>
              </>
            ) : (
              <>
                <Text style={styles.emptyTitle}>No Participants</Text>
                <Text style={styles.emptyText}>
                  Pull to refresh or search by name/email
                </Text>
              </>
            )}
          </View>
        }
        contentContainerStyle={filteredParticipants.length === 0 ? styles.emptyList : styles.listContent}
      />

      <FilterSheet
        visible={isFilterSheetVisible}
        onClose={() => setIsFilterSheetVisible(false)}
        rules={rules}
        onRulesChange={setRules}
        conjunction={conjunction}
        onConjunctionChange={setConjunction}
        sort={sort}
        onSortChange={setSort}
        savedViews={savedViews}
        onSaveView={saveView}
        onDeleteView={deleteView}
        filterContext={filterContext}
      />
    </View>
  );

  if (useSplitView) {
    return (
      <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
        <SplitView
          sidebar={sidebar}
          detail={selectedParticipant ? (
            <ParticipantDetailContent
              participant={selectedParticipant}
              topInset={16}
              bottomInset={100}
            />
          ) : null}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      {sidebar}
    </SafeAreaView>
  );
}

interface ViewChipProps {
  label: string;
  count: number;
  isActive: boolean;
  isSaved: boolean;
  onPress: () => void;
}

function ViewChip({ label, count, isActive, isSaved, onPress }: ViewChipProps) {
  const { colors } = useTheme();
  const ui = useUiStyles();
  return (
    <TouchableOpacity
      style={[ui.chip, isActive && ui.chipActive]}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityState={{ selected: isActive }}
    >
      {isSaved && (
        <Ionicons name="bookmark" size={12} color={isActive ? colors.text.inverse : colors.gray[400]} />
      )}
      <Text style={[ui.chipText, isActive && ui.chipTextActive]}>{label}</Text>
      <View style={[ui.chipBadge, isActive && ui.chipBadgeActive]}>
        <Text style={[ui.chipBadgeText, isActive && ui.chipBadgeTextActive]}>{count}</Text>
      </View>
    </TouchableOpacity>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  filtersContainer: {
    paddingTop: 8,
    paddingBottom: 4,
  },
  filtersScroll: {
    paddingHorizontal: 16,
    gap: 8,
  },
  filterSpacer: {
    height: 8,
  },
  toolButton: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.gray[300],
    backgroundColor: colors.surface,
  },
  toolButtonActive: {
    borderColor: colors.red,
    backgroundColor: colors.red + '10',
  },
  toolButtonText: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.gray[600],
  },
  toolButtonTextActive: {
    color: colors.text.accent,
  },
  ruleChip: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.red + '55',
    backgroundColor: colors.red + '10',
    maxWidth: 240,
  },
  ruleChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.text.accent,
  },
  loadingContainer: {
    padding: 16,
    alignItems: 'center',
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
    gap: 10,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
    paddingTop: 64,
  },
  emptyList: {
    flexGrow: 1,
  },
  listContent: {
    paddingBottom: 100,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: colors.text.primary,
    marginBottom: 8,
  },
  emptyText: {
    fontSize: 14,
    color: colors.text.secondary,
    textAlign: 'center',
    maxWidth: 300,
    lineHeight: 20,
  },
});
