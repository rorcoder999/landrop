/**
 * Pairing (§9): scan the server's QR, or type the PIN it prints.
 *
 * A scanned code is not trusted on sight — `parsePairingUrl` refuses anything
 * that is not a LANDROP `/pair` URL, so pointing the camera at a Wi-Fi code or
 * a payment link does nothing.
 *
 * The scanner is a full-bleed camera behind a cut-out frame rather than a
 * boxed preview: aiming a phone is easier when the whole screen is the
 * viewfinder.
 */

import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PIN_LENGTH } from '@landrop/shared';
import {
  Body,
  Button,
  Card,
  Empty,
  Eyebrow,
  Field,
  GlassPane,
  Heading,
  Ionicons,
  Mono,
  Screen,
  useTheme,
} from '../src/components/ui.tsx';
import { api, type Connection } from '../src/api/client.ts';
import { buildBaseUrl, normalisePin, parsePairingUrl } from '../src/lib/pairing.ts';
import { useServers } from '../src/store/servers.ts';
import { radius, space, text as textSize, weight } from '../src/theme.ts';

export default function Pair() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ host?: string; port?: string; scan?: string }>();
  const remember = useServers((state) => state.remember);

  const [host, setHost] = useState(params.host ?? '');
  const [port, setPort] = useState(Number(params.port ?? 7420));
  const [pin, setPin] = useState('');
  const [deviceName, setDeviceName] = useState(
    Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'Android phone' : 'Phone',
  );
  const [serverName, setServerName] = useState<string | null>(null);
  const [scanning, setScanning] = useState(params.scan === '1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [permission, requestPermission] = useCameraPermissions();

  const connection = (): Connection => ({ baseUrl: buildBaseUrl(host, port), token: null });

  // Confirm the address answers, and learn what the server calls itself.
  useEffect(() => {
    if (!host) return;
    let cancelled = false;
    void api
      .health(connection())
      .then((health) => !cancelled && setServerName(health.deviceName))
      .catch(() => !cancelled && setServerName(null));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, port]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const result = await api.pair(connection(), {
        pin,
        deviceName: deviceName.trim(),
        platform: Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'other',
      });
      await remember({
        address: { host, port, baseUrl: buildBaseUrl(host, port) },
        name: result.serverName,
        deviceId: result.deviceId,
        token: result.token,
      });
      router.replace('/browse');
    } catch (cause) {
      setError((cause as Error).message);
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  /* ------------------------------------------------------------- scanning */

  if (scanning) {
    if (!permission?.granted) {
      return (
        <Screen>
          <View style={{ flex: 1, justifyContent: 'center' }}>
            <Empty
              icon="camera-outline"
              title="LANDROP needs the camera"
              detail="Only to read the pairing code on your computer's screen. It is used for nothing else."
            >
              <Button
                label="Allow camera"
                icon="checkmark"
                variant="primary"
                full
                onPress={() => void requestPermission()}
              />
              <Button label="Enter the PIN instead" full onPress={() => setScanning(false)} />
            </Empty>
          </View>
        </Screen>
      );
    }

    return (
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        <CameraView
          style={StyleSheet.absoluteFill}
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={({ data }) => {
            const parsed = parsePairingUrl(data);
            // Every other QR code in the world is silently ignored.
            if (!parsed) return;
            setScanning(false);
            setHost(parsed.host);
            setPort(parsed.port);
            if (parsed.pin) setPin(parsed.pin);
          }}
        />

        {/* Reticle */}
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <View
            style={{
              width: 240,
              height: 240,
              borderRadius: radius.xl,
              borderWidth: 2,
              borderColor: 'rgba(255,255,255,0.9)',
            }}
          />
        </View>

        <View
          style={{
            position: 'absolute',
            left: space.s4,
            right: space.s4,
            bottom: insets.bottom + space.s5,
            gap: space.s3,
          }}
        >
          <GlassPane blur level="strong" radius={radius.lg}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.s3,
                padding: space.s4,
              }}
            >
              <Ionicons name="qr-code-outline" size={20} color={theme.ink} />
              <Body style={{ flex: 1, fontSize: textSize.label }}>
                Point the camera at the QR code in the server&rsquo;s terminal.
              </Body>
            </View>
          </GlassPane>
          <Button label="Enter the PIN instead" full onPress={() => setScanning(false)} />
        </View>
      </View>
    );
  }

  /* ---------------------------------------------------------------- form */

  const ready = normalisePin(pin) !== null && host.trim() !== '' && deviceName.trim() !== '';

  return (
    <Screen>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={{
            padding: space.s4,
            paddingTop: insets.top + 64,
            paddingBottom: insets.bottom + space.s8,
            gap: space.s5,
          }}
          keyboardShouldPersistTaps="handled"
        >
          <View style={{ gap: space.s2 }}>
            <Heading>Pair with your computer</Heading>
            <Body muted>
              LANDROP prints a PIN and a QR code in the terminal where it is running. Either one
              works.
            </Body>
          </View>

          {/* Server */}
          <View style={{ gap: space.s3 }}>
            <Eyebrow>Server</Eyebrow>
            <Field
              value={host}
              onChangeText={setHost}
              placeholder="10.0.0.5"
              label="Server address"
              icon="globe-outline"
              mono
              inputMode="url"
            />
            {serverName ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s2, paddingHorizontal: space.s3 }}>
                <Ionicons name="checkmark-circle" size={15} color={theme.flow} />
                <Mono style={{ color: theme.flow }}>Reached {serverName}</Mono>
              </View>
            ) : host ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s2, paddingHorizontal: space.s3 }}>
                <Ionicons name="ellipse-outline" size={15} color={theme.signal} />
                <Mono style={{ color: theme.signal }}>No answer from that address yet.</Mono>
              </View>
            ) : null}
          </View>

          {/* PIN */}
          <View style={{ gap: space.s3 }}>
            <Eyebrow>PIN</Eyebrow>
            <Field
              value={pin}
              onChangeText={(value) => setPin(value.replace(/\D/g, '').slice(0, PIN_LENGTH))}
              placeholder={'0'.repeat(PIN_LENGTH)}
              label="Pairing PIN"
              big
              inputMode="numeric"
              maxLength={PIN_LENGTH}
            />
            <Body muted style={{ fontSize: textSize.label, paddingHorizontal: space.s3 }}>
              The {PIN_LENGTH}-digit code in the terminal running the server. It rotates every 5
              minutes.
            </Body>
            <Button
              label="Scan the QR instead"
              icon="qr-code-outline"
              full
              onPress={() => setScanning(true)}
            />
          </View>

          {/* This device */}
          <View style={{ gap: space.s3 }}>
            <Eyebrow>This device</Eyebrow>
            <Field
              value={deviceName}
              onChangeText={setDeviceName}
              label="A name for this device"
              icon="phone-portrait-outline"
              autoCapitalize="words"
            />
            <Body muted style={{ fontSize: textSize.label, paddingHorizontal: space.s3 }}>
              This is the name your computer will show for this phone.
            </Body>
          </View>

          {error ? (
            <Card>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
                <Ionicons name="alert-circle" size={20} color={theme.signal} />
                <Body style={{ flex: 1, color: theme.signal, fontWeight: weight.medium }}>
                  {error}
                </Body>
              </View>
            </Card>
          ) : null}

          <Button
            label="Pair"
            icon="link"
            variant="primary"
            full
            busy={busy}
            disabled={!ready}
            onPress={() => void submit()}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
