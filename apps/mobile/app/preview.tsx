/**
 * Preview (§9): image, video streamed over Range, text, PDF, and a download
 * card for everything else.
 *
 * Downloads go to app storage, to Photos via expo-media-library, or straight to
 * the OS share sheet — the three destinations §9 names.
 *
 * PDFs open in the system's own in-app browser (SFSafariViewController on iOS,
 * a Custom Tab on Android), both of which render PDFs. That is deliberate: the
 * alternative is bundling a second copy of pdf.js into a React Native app to
 * redraw what the platform already draws better, and the URL already carries
 * its own `?token=`, so nothing extra has to be handed across.
 *
 * Media sits on black rather than the app's ground gradient. A photo is the
 * subject here, and a coloured surround shifts how its colours read.
 */

import { useEffect, useState } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';
import { Image } from 'expo-image';
import { Video, ResizeMode } from 'expo-av';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as FileSystem from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import * as Sharing from 'expo-sharing';
import * as WebBrowser from 'expo-web-browser';
import { formatBytes } from '@landrop/shared';
import {
  Body,
  Empty,
  FileGlyph,
  GlassPane,
  Heading,
  Ionicons,
  Mono,
  Screen,
  SheetAction,
  useTheme,
} from '../src/components/ui.tsx';
import { api, fileUrl } from '../src/api/client.ts';
import { useServers } from '../src/store/servers.ts';
import { radius, space, text as textSize } from '../src/theme.ts';

export default function Preview() {
  const theme = useTheme();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const params = useLocalSearchParams<{
    root: string;
    path: string;
    name: string;
    kind: string;
  }>();

  const connection = useServers((state) => state.connection());
  const [text, setText] = useState<string | null>(null);
  const [size, setSize] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const media = params.kind === 'image' || params.kind === 'video';

  useEffect(() => {
    navigation.setOptions({ title: params.name ?? '' });
  }, [navigation, params.name]);

  useEffect(() => {
    if (!connection) return;
    void api
      .stat(connection, params.root, params.path)
      .then((stat) => setSize(stat.size))
      .catch(() => setSize(null));

    if (params.kind === 'text' || params.kind === 'code') {
      void api
        .text(connection, params.root, params.path)
        .then((file) => setText(file.content))
        .catch(() => setText(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection?.baseUrl, params.root, params.path, params.kind]);

  if (!connection) return <Screen />;
  const url = fileUrl(connection, params.root, params.path);

  /** Download once, then hand the local copy to whichever destination. */
  async function download(): Promise<string | null> {
    const target = `${FileSystem.documentDirectory}${params.name}`;
    const result = await FileSystem.downloadAsync(url, target);
    return result.status === 200 ? result.uri : null;
  }

  async function saveToDevice() {
    setBusy('save');
    setNote(null);
    try {
      const uri = await download();
      setNote(uri ? `Saved to app storage as ${params.name}` : 'The server refused that download.');
    } catch (cause) {
      setNote((cause as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function saveToPhotos() {
    setBusy('photos');
    setNote(null);
    try {
      const permission = await MediaLibrary.requestPermissionsAsync();
      if (!permission.granted) {
        setNote('LANDROP needs permission to add to your photo library.');
        return;
      }
      const uri = await download();
      if (!uri) {
        setNote('The server refused that download.');
        return;
      }
      await MediaLibrary.saveToLibraryAsync(uri);
      setNote('Saved to your photo library.');
    } catch (cause) {
      setNote((cause as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function openPdf() {
    setBusy('pdf');
    setNote(null);
    try {
      await WebBrowser.openBrowserAsync(url);
    } catch (cause) {
      setNote((cause as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function share() {
    setBusy('share');
    setNote(null);
    try {
      if (!(await Sharing.isAvailableAsync())) {
        setNote('Sharing is not available on this device.');
        return;
      }
      const uri = await download();
      if (uri) await Sharing.shareAsync(uri);
    } catch (cause) {
      setNote((cause as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen style={media ? { backgroundColor: '#000' } : undefined}>
      <View
        style={{
          flex: 1,
          justifyContent: 'center',
          backgroundColor: media ? '#000' : 'transparent',
        }}
      >
        {params.kind === 'image' && (
          <Image
            source={{ uri: url }}
            style={{ width, flex: 1 }}
            contentFit="contain"
            transition={160}
            // expo-image handles zoom through its own gesture support on a
            // double tap; a full pan-and-zoom surface is a later refinement.
            allowDownscaling={false}
          />
        )}

        {(params.kind === 'video' || params.kind === 'audio') && (
          // Seeking works because /api/file answers Range with 206.
          <Video
            source={{ uri: url }}
            style={{ width, aspectRatio: params.kind === 'audio' ? 4 : 16 / 9 }}
            useNativeControls
            resizeMode={ResizeMode.CONTAIN}
            shouldPlay
          />
        )}

        {(params.kind === 'text' || params.kind === 'code') && (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{
              padding: space.s4,
              paddingTop: insets.top + 64,
            }}
          >
            <GlassPane radius={radius.md}>
              <View style={{ padding: space.s4 }}>
                <Mono size={textSize.caption}>{text ?? 'Reading…'}</Mono>
              </View>
            </GlassPane>
          </ScrollView>
        )}

        {params.kind === 'pdf' && (
          <Empty
            icon="document-text-outline"
            title={params.name}
            detail={size !== null ? `${formatBytes(size)} · PDF` : 'PDF'}
          />
        )}

        {!['image', 'video', 'audio', 'text', 'code', 'pdf'].includes(params.kind) && (
          <View style={{ alignItems: 'center', gap: space.s4, padding: space.s6 }}>
            <FileGlyph kind={params.kind} isDir={false} size={88} />
            <Heading style={{ textAlign: 'center' }}>{params.name}</Heading>
            <Mono muted>
              {size !== null ? `${formatBytes(size)} · ${params.kind}` : params.kind}
            </Mono>
          </View>
        )}
      </View>

      {/* Destinations. */}
      <View style={{ padding: space.s3, paddingBottom: insets.bottom + space.s3, gap: space.s2 }}>
        {note ? (
          <GlassPane blur radius={radius.md} level="strong">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3, padding: space.s3 }}>
              <Ionicons name="information-circle-outline" size={18} color={theme.inkMuted} />
              <Body muted style={{ flex: 1, fontSize: textSize.label }}>
                {note}
              </Body>
            </View>
          </GlassPane>
        ) : null}

        <GlassPane blur level="strong" radius={radius.lg} depth={2}>
          <View style={{ padding: space.s2 }}>
            {params.kind === 'pdf' && (
              <SheetAction
                icon="book-outline"
                label="Read this PDF"
                busy={busy === 'pdf'}
                onPress={() => void openPdf()}
              />
            )}
            <SheetAction
              icon="download-outline"
              label="Save to this device"
              busy={busy === 'save'}
              onPress={() => void saveToDevice()}
            />
            <SheetAction
              icon="images-outline"
              label="Save to Photos"
              busy={busy === 'photos'}
              onPress={() => void saveToPhotos()}
            />
            <SheetAction
              icon="share-outline"
              label="Share…"
              busy={busy === 'share'}
              onPress={() => void share()}
            />
          </View>
        </GlassPane>
      </View>
    </Screen>
  );
}
