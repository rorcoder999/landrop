/**
 * The root stack.
 *
 * Everything before a server exists — discovery and pairing — lives here.
 * Everything after it lives in the `(app)` tab group, so the three places you
 * move between once connected are one thumb-reach apart instead of buried in a
 * back stack.
 *
 * Headers are transparent with a blurred backdrop, so content scrolls *under*
 * the status bar rather than stopping short of it. That is what makes the app
 * look like it belongs on a modern phone.
 */

import { useEffect } from 'react';
import { Platform, View } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { BlurView } from 'expo-blur';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useColorScheme } from 'react-native';
import { dark, light, text as textSize, weight } from '../src/theme.ts';
import { useServers } from '../src/store/servers.ts';
import { clearScratch } from '../src/api/uploads.ts';

/** The blurred pane behind a transparent header. */
function HeaderGlass() {
  const scheme = useColorScheme();
  const theme = scheme === 'dark' ? dark : light;

  if (Platform.OS === 'web') {
    return <View style={{ flex: 1, backgroundColor: theme.ground }} />;
  }

  return (
    <BlurView
      tint={theme.blurTint}
      intensity={theme.blurIntensity}
      experimentalBlurMethod="dimezisBlurView"
      style={{ flex: 1 }}
    >
      <View style={{ flex: 1, backgroundColor: theme.glass }} />
    </BlurView>
  );
}

export default function RootLayout() {
  const scheme = useColorScheme();
  const theme = scheme === 'dark' ? dark : light;
  const load = useServers((state) => state.load);

  useEffect(() => {
    // §9: remembers paired servers and auto-connects.
    void load();
    // Staged chunks from a crashed upload are dead weight; the server keeps
    // the real resume state.
    void clearScratch();
  }, [load]);

  return (
    <SafeAreaProvider>
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.ground }}>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        <Stack
          screenOptions={{
            headerTransparent: true,
            headerBackground: () => <HeaderGlass />,
            headerShadowVisible: false,
            headerTintColor: theme.ink,
            headerTitleStyle: {
              fontSize: textSize.heading,
              fontWeight: weight.semibold,
              color: theme.ink,
            },
            contentStyle: { backgroundColor: theme.ground },
            animation: 'slide_from_right',
          }}
        >
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="(app)" options={{ headerShown: false }} />
          <Stack.Screen
            name="pair"
            options={{ title: 'Pair a server', presentation: 'modal', animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="preview"
            options={{
              title: '',
              presentation: 'fullScreenModal',
              headerShown: true,
              animation: 'fade',
            }}
          />
        </Stack>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
}
