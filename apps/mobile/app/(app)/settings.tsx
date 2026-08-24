/**
 * Settings (§9): what this phone is connected to, what it is holding offline,
 * and which servers it remembers.
 *
 * Destructive actions stay as plain labelled buttons rather than icons —
 * "Forget this server" throws away a pairing token, and that deserves a
 * sentence rather than a glyph the user has to decode.
 */

import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MeResult } from '@landrop/shared';
import { formatBytes, formatWhen } from '@landrop/shared';
import {
  Badge,
  Body,
  Button,
  Card,
  Divider,
  Eyebrow,
  GlassPane,
  Heading,
  Ionicons,
  Mono,
  Screen,
  useTheme,
} from '../../src/components/ui.tsx';
import { api } from '../../src/api/client.ts';
import { useServers } from '../../src/store/servers.ts';
import { usePins } from '../../src/store/pins.ts';
import { radius, space, text as textSize, weight } from '../../src/theme.ts';
import { tabBarInset } from './_layout.tsx';

export default function Settings() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const servers = useServers((state) => state.servers);
  const activeKey = useServers((state) => state.activeKey);
  const connection = useServers((state) => state.connection());
  const forget = useServers((state) => state.forget);
  const disconnect = useServers((state) => state.disconnect);

  const pins = usePins((state) => state.pins);
  const checking = usePins((state) => state.checking);
  const unpin = usePins((state) => state.unpin);
  const reconcile = usePins((state) => state.reconcile);
  const forgetPins = usePins((state) => state.forgetServer);
  const totalBytes = pins.reduce((sum, held) => sum + held.size, 0);

  const [me, setMe] = useState<MeResult | null>(null);

  useEffect(() => {
    if (!connection) return;
    void api
      .me(connection)
      .then(setMe)
      .catch(() => setMe(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection?.baseUrl, connection?.token]);

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + space.s3,
          paddingHorizontal: space.s4,
          paddingBottom: tabBarInset(insets.bottom),
          gap: space.s6,
        }}
      >
        <View style={{ gap: space.s1 }}>
          <Eyebrow>This phone</Eyebrow>
          <Heading>Settings</Heading>
        </View>

        {/* Connection */}
        {me ? (
          <Card blur>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
              <View
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: radius.sm,
                  backgroundColor: theme.accentWash,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Ionicons name="desktop-outline" size={21} color={theme.accent} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Eyebrow>Connected to</Eyebrow>
                <Body style={{ fontWeight: weight.semibold }} numberOfLines={1}>
                  {me.capabilities.deviceName}
                </Body>
              </View>
              <Badge tone="flow">live</Badge>
            </View>

            <Divider />

            <Row label="Paired as" value={me.device.name} />
            <Row
              label="Roots"
              value={`${me.capabilities.roots.length} root${me.capabilities.roots.length === 1 ? '' : 's'}`}
            />
            <Row label="Upload limit" value={formatBytes(me.capabilities.maxUploadBytes)} />
            <Row label="Thumbnails" value={me.capabilities.thumbnails ? 'on' : 'off'} />
          </Card>
        ) : null}

        {/* Offline copies */}
        <View style={{ gap: space.s3 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
            <Eyebrow style={{ flex: 1 }}>Kept offline</Eyebrow>
            {pins.length > 0 ? (
              <Mono muted size={textSize.micro}>
                {formatBytes(totalBytes)}
              </Mono>
            ) : null}
          </View>

          {pins.length === 0 ? (
            <GlassPane radius={radius.md}>
              <View style={{ flexDirection: 'row', gap: space.s3, padding: space.s4 }}>
                <Ionicons name="cloud-download-outline" size={20} color={theme.inkMuted} />
                <Body muted style={{ flex: 1, fontSize: textSize.label }}>
                  Nothing yet. Long-press a file and choose “Keep offline” to hold a copy on this
                  phone.
                </Body>
              </View>
            </GlassPane>
          ) : (
            <>
              {pins.map((held) => (
                <GlassPane key={held.key} radius={radius.md}>
                  <View style={{ padding: space.s4, gap: space.s3 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
                      <Ionicons name="cloud-offline" size={18} color={theme.flow} />
                      <Body style={{ flex: 1, fontWeight: weight.medium }} numberOfLines={1}>
                        {held.name}
                      </Body>
                    </View>
                    <Mono muted size={textSize.micro}>
                      {held.root}:/{held.path}
                    </Mono>
                    <Mono muted size={textSize.micro}>
                      {formatBytes(held.size)} · checked {formatWhen(held.syncedAt)}
                    </Mono>
                    <Button
                      label="Remove the offline copy"
                      icon="trash-outline"
                      variant="danger"
                      compact
                      onPress={() => void unpin(held.key)}
                    />
                  </View>
                </GlassPane>
              ))}
              <Button
                label="Check them against the server"
                icon="refresh"
                busy={checking}
                full
                onPress={() => {
                  if (connection) void reconcile(connection);
                }}
              />
            </>
          )}
        </View>

        {/* Remembered servers */}
        <View style={{ gap: space.s3 }}>
          <Eyebrow>Remembered servers</Eyebrow>
          {servers.length === 0 ? (
            <Body muted>None yet.</Body>
          ) : (
            servers.map((server) => (
              <GlassPane key={server.key} radius={radius.md}>
                <View style={{ padding: space.s4, gap: space.s3 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
                    <Body style={{ flex: 1, fontWeight: weight.medium }} numberOfLines={1}>
                      {server.name}
                    </Body>
                    {server.key === activeKey ? <Badge tone="accent">connected</Badge> : null}
                  </View>
                  <Mono muted size={textSize.micro}>
                    {server.host}:{server.port} · paired {formatWhen(server.pairedAt)}
                  </Mono>
                  <Button
                    label="Forget this server"
                    icon="close-circle-outline"
                    variant="danger"
                    compact
                    onPress={() => {
                      void forget(server.key)
                        .then(() => forgetPins(server.key))
                        .then(() => {
                          if (server.key === activeKey) router.replace('/');
                        });
                    }}
                  />
                </View>
              </GlassPane>
            ))
          )}
        </View>

        <Button
          label="Disconnect"
          icon="log-out-outline"
          full
          onPress={() => {
            disconnect();
            router.replace('/');
          }}
        />
      </ScrollView>
    </Screen>
  );
}

/** A label/value pair — the shape most of the connection card is made of. */
function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
      <Body muted style={{ flex: 1, fontSize: textSize.label }}>
        {label}
      </Body>
      <Mono size={textSize.caption}>{value}</Mono>
    </View>
  );
}
