/**
 * The connected app: files, transfers, settings.
 *
 * A floating glass pill rather than a full-width bar. It sits above the
 * content instead of walling it off, which is what lets the ground gradient
 * stay visible the whole way down the screen — and on a tall phone it puts
 * every destination inside thumb reach.
 *
 * Screens compensate for it with `tabBarInset()`, since a floating bar sits
 * over the scroll area rather than shortening it.
 */

import { Platform, StyleSheet, View } from 'react-native';
import { Tabs } from 'expo-router';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radius, space, text as textSize, useTheme, weight } from '../../src/theme.ts';
import { useTransfers } from '../../src/store/transfers.ts';

/** Height of the floating bar, without the safe-area gap beneath it. */
export const TAB_BAR_HEIGHT = 64;

/** What a scroll view has to clear so its last row is not under the bar. */
export function tabBarInset(bottomInset: number) {
  return TAB_BAR_HEIGHT + bottomInset + space.s5;
}

export default function AppTabs() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const active = useTransfers((state) => state.transfers.filter((t) => !t.finishedAt).length);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.inkMuted,
        tabBarShowLabel: true,
        tabBarLabelStyle: {
          fontSize: textSize.micro,
          fontWeight: weight.semibold,
          marginTop: 2,
        },
        tabBarItemStyle: { paddingVertical: space.s2 },
        tabBarStyle: {
          position: 'absolute',
          left: space.s4,
          right: space.s4,
          bottom: insets.bottom + space.s2,
          height: TAB_BAR_HEIGHT,
          borderRadius: radius.full,
          borderTopWidth: 0,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.border,
          backgroundColor: 'transparent',
          overflow: 'hidden',
          elevation: 12,
          shadowColor: '#000',
          shadowOpacity: 0.24,
          shadowRadius: 24,
          shadowOffset: { width: 0, height: 10 },
        },
        tabBarBackground: () =>
          Platform.OS === 'web' ? (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.glassRaised }]} />
          ) : (
            <BlurView
              tint={theme.blurTint}
              intensity={theme.blurIntensity + 20}
              experimentalBlurMethod="dimezisBlurView"
              style={StyleSheet.absoluteFill}
            >
              <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.glassStrong }]} />
            </BlurView>
          ),
      }}
    >
      <Tabs.Screen
        name="browse"
        options={{
          title: 'Files',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'folder-open' : 'folder-outline'} size={22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="transfers"
        options={{
          title: 'Transfers',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'swap-vertical' : 'swap-vertical-outline'} size={22} color={color} />
          ),
          // The count is the point of the tab: it is how you know something is
          // still moving after you have navigated away from it.
          tabBarBadge: active > 0 ? active : undefined,
          tabBarBadgeStyle: {
            backgroundColor: theme.accent,
            color: theme.accentInk,
            fontSize: 10,
            fontWeight: weight.bold,
          },
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'settings' : 'settings-outline'} size={22} color={color} />
          ),
        }}
      />
    </Tabs>
  );
}
