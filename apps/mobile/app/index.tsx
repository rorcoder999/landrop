/**
 * Discover (§9).
 *
 * Zeroconf scan, remembered servers, and manual entry. The remembered list
 * comes first: the common case is opening the app at home, where the server you
 * used yesterday is the one you want, and it should be one tap away rather
 * than something you wait for a scan to rediscover.
 */

import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatWhen } from '@landrop/shared';
import {
  Body,
  Button,
  Card,
  Display,
  Empty,
  Eyebrow,
  Field,
  GlassPane,
  Ionicons,
  Mono,
  Screen,
  useTheme,
} from '../src/components/ui.tsx';
import { discovery, type DiscoveredServer } from '../src/lib/discovery.ts';
import { parseServerAddress } from '../src/lib/pairing.ts';
import { useServers } from '../src/store/servers.ts';
import { radius, space, text as textSize, weight } from '../src/theme.ts';

export default function Discover() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const servers = useServers((state) => state.servers);
  const loaded = useServers((state) => state.loaded);
  const activeKey = useServers((state) => state.activeKey);
  const connect = useServers((state) => state.connect);

  const [found, setFound] = useState<DiscoveredServer[]>([]);
  const [scanning, setScanning] = useState(false);
  const [manual, setManual] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = discovery.subscribe(setFound);
    setScanning(discovery.start());
    return () => {
      unsubscribe();
      discovery.stop();
    };
  }, []);

  // Already connected: go straight to the files.
  useEffect(() => {
    if (loaded && activeKey) router.replace('/browse');
  }, [loaded, activeKey]);

  const openPairing = (host: string, port: number) =>
    router.push({ pathname: '/pair', params: { host, port: String(port) } });

  const submitManual = () => {
    const address = parseServerAddress(manual);
    if (!address) {
      setManualError('That is not an address LANDROP can reach.');
      return;
    }
    setManualError(null);
    openPairing(address.host, address.port);
  };

  const rescan = () => {
    discovery.stop();
    setScanning(discovery.start());
  };

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + space.s6,
          paddingBottom: insets.bottom + space.s8,
          paddingHorizontal: space.s4,
          gap: space.s6,
        }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={false} onRefresh={rescan} tintColor={theme.inkMuted} />
        }
      >
        {/* Masthead */}
        <View style={{ gap: space.s2, paddingTop: space.s2 }}>
          <Display>LANDROP</Display>
          <Body muted>Your files, on your own network. Nothing leaves the building.</Body>
        </View>

        {servers.length > 0 && (
          <View style={{ gap: space.s3 }}>
            <Eyebrow>Paired</Eyebrow>
            {servers.map((server) => {
              const busy = connecting === server.key;
              return (
                <Pressable
                  key={server.key}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={`Connect to ${server.name}`}
                  onPress={() => {
                    setConnecting(server.key);
                    void connect(server.key)
                      .then((ok) => {
                        if (ok) router.replace('/browse');
                        else openPairing(server.host, server.port);
                      })
                      .finally(() => setConnecting(null));
                  }}
                  style={({ pressed }) => ({
                    opacity: pressed ? 0.85 : 1,
                    transform: [{ scale: pressed ? 0.99 : 1 }],
                  })}
                >
                  <GlassPane radius={radius.lg} depth={1}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: space.s4,
                        padding: space.s4,
                      }}
                    >
                      <View
                        style={{
                          width: 46,
                          height: 46,
                          borderRadius: radius.sm,
                          backgroundColor: theme.accentWash,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Ionicons name="desktop-outline" size={22} color={theme.accent} />
                      </View>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Body style={{ fontWeight: weight.semibold }} numberOfLines={1}>
                          {server.name}
                        </Body>
                        <Mono muted>
                          {server.host}:{server.port} · {formatWhen(server.lastUsedAt)}
                        </Mono>
                      </View>
                      {busy ? (
                        <ActivityIndicator size="small" color={theme.accent} />
                      ) : (
                        <Ionicons name="chevron-forward" size={20} color={theme.inkFaint} />
                      )}
                    </View>
                  </GlassPane>
                </Pressable>
              );
            })}
          </View>
        )}

        {/* On this network */}
        <View style={{ gap: space.s3 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Eyebrow>On this network</Eyebrow>
            {scanning ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s2 }}>
                <ActivityIndicator size="small" color={theme.flow} />
                <Mono muted size={textSize.micro}>
                  scanning
                </Mono>
              </View>
            ) : null}
          </View>

          {!scanning ? (
            <GlassPane radius={radius.md}>
              <View style={{ flexDirection: 'row', gap: space.s3, padding: space.s4 }}>
                <Ionicons name="information-circle-outline" size={20} color={theme.inkMuted} />
                <Body muted style={{ flex: 1, fontSize: textSize.label }}>
                  Discovery needs a development build — it uses native code, so it cannot run in
                  Expo Go. Enter the address below instead.
                </Body>
              </View>
            </GlassPane>
          ) : found.length === 0 ? (
            <Empty
              icon="radio-outline"
              title="Looking for servers…"
              detail="Make sure LANDROP is running on your computer and both devices are on the same network."
            />
          ) : (
            found.map((server) => (
              <Pressable
                key={server.key}
                accessibilityRole="button"
                accessibilityLabel={`Pair with ${server.name}`}
                onPress={() => openPairing(server.host, server.port)}
                style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
              >
                <GlassPane radius={radius.lg}>
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: space.s4,
                      padding: space.s4,
                    }}
                  >
                    <View
                      style={{
                        width: 46,
                        height: 46,
                        borderRadius: radius.sm,
                        backgroundColor: theme.flowWash,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Ionicons name="wifi" size={22} color={theme.flow} />
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Body style={{ fontWeight: weight.semibold }} numberOfLines={1}>
                        {server.name}
                      </Body>
                      <Mono muted>
                        {server.host}:{server.port}
                      </Mono>
                    </View>
                    <Ionicons name="add-circle-outline" size={22} color={theme.accent} />
                  </View>
                </GlassPane>
              </Pressable>
            ))
          )}
        </View>

        {/* Manual entry */}
        <View style={{ gap: space.s3 }}>
          <Eyebrow>Connect by address</Eyebrow>
          <Card>
            <Field
              value={manual}
              onChangeText={(value) => {
                setManual(value);
                setManualError(null);
              }}
              placeholder="10.0.0.5:7420"
              label="Server address"
              icon="globe-outline"
              error={manualError}
              mono
              inputMode="url"
              onSubmitEditing={submitManual}
            />
            <Button label="Connect" icon="arrow-forward" variant="primary" full onPress={submitManual} />
          </Card>

          <Button
            label="Scan a pairing QR"
            icon="qr-code-outline"
            full
            onPress={() => router.push('/pair?scan=1')}
          />
        </View>
      </ScrollView>
    </Screen>
  );
}
