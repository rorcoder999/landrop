/**
 * Transfers (§9).
 *
 * The Transfer Bay's strip, adapted to a phone: the operation and its endpoints
 * on top, live figures in tabular mono beneath, and a progress rail along the
 * card's bottom edge (§7). A failed strip flips that rail and its left edge to
 * the signal colour, so a glance down the list finds trouble without reading.
 */

import { useEffect, useMemo } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatBytes, truncateMiddle } from '@landrop/shared';
import {
  Badge,
  Body,
  Button,
  Empty,
  Eyebrow,
  GlassPane,
  Heading,
  Ionicons,
  Mono,
  ProgressRail,
  Screen,
  useTheme,
} from '../../src/components/ui.tsx';
import { isActive, useTransfers, type Transfer } from '../../src/store/transfers.ts';
import { radius, space, text as textSize, weight } from '../../src/theme.ts';
import { tabBarInset } from './_layout.tsx';

export default function Transfers() {
  const insets = useSafeAreaInsets();
  const transfers = useTransfers((state) => state.transfers);
  const syncJobs = useTransfers((state) => state.syncJobs);
  const clearFinished = useTransfers((state) => state.clearFinished);

  const running = useMemo(() => transfers.filter((t) => isActive(t.state)).length, [transfers]);
  const finished = useMemo(() => transfers.filter((t) => t.finishedAt !== null).length, [transfers]);

  useEffect(() => {
    void syncJobs();
    // Server-side jobs are polled here; the phone does not hold a WebSocket
    // open in the background just to watch a copy finish.
    const timer = setInterval(() => void syncJobs(), 1500);
    return () => clearInterval(timer);
  }, [syncJobs]);

  return (
    <Screen>
      <View style={{ paddingTop: insets.top + space.s3, paddingHorizontal: space.s4, gap: space.s1 }}>
        <Eyebrow>Transfer bay</Eyebrow>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
          <Heading style={{ flex: 1 }}>Transfers</Heading>
          {running > 0 ? <Badge tone="flow">{`${running} active`}</Badge> : null}
        </View>
      </View>

      {transfers.length === 0 ? (
        <Empty
          icon="swap-vertical-outline"
          title="Nothing in flight."
          detail="Uploads and file operations show up here while they run, and stay until you clear them."
        />
      ) : (
        <FlatList
          data={transfers}
          keyExtractor={(transfer) => transfer.id}
          contentContainerStyle={{
            padding: space.s4,
            paddingBottom: tabBarInset(insets.bottom),
            gap: space.s3,
          }}
          renderItem={({ item }) => <Strip transfer={item} />}
          ListFooterComponent={
            finished > 0 ? (
              <View style={{ paddingTop: space.s3, alignItems: 'center' }}>
                <Button label="Clear finished" icon="close-circle-outline" onPress={clearFinished} />
              </View>
            ) : null
          }
        />
      )}
    </Screen>
  );
}

function Strip({ transfer }: { transfer: Transfer }) {
  const theme = useTheme();
  const cancel = useTransfers((state) => state.update);

  const percent =
    transfer.totalBytes > 0
      ? Math.min(100, (transfer.movedBytes / transfer.totalBytes) * 100)
      : isActive(transfer.state)
        ? 0
        : 100;

  const failed = transfer.state === 'failed' || transfer.state === 'cancelled';
  const done = transfer.state === 'done';
  const live = isActive(transfer.state);

  const icon = failed
    ? 'alert-circle'
    : done
      ? 'checkmark-circle'
      : transfer.kind === 'upload'
        ? 'arrow-up-circle'
        : 'arrow-down-circle';

  const tint = failed ? theme.signal : done ? theme.accent : theme.flow;

  return (
    <GlassPane radius={radius.lg} depth={1} style={{ opacity: transfer.state === 'paused' ? 0.5 : 1 }}>
      {/* The left edge states the outcome before any text is read. */}
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: 3,
          backgroundColor: failed ? theme.signal : 'transparent',
        }}
      />

      <View style={{ padding: space.s4, gap: space.s3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
          <Ionicons name={icon} size={22} color={tint} />
          <View style={{ flex: 1, gap: 2 }}>
            <Body numberOfLines={1} style={{ fontWeight: weight.medium }}>
              {truncateMiddle(transfer.from, 30)}
            </Body>
            {transfer.to ? (
              <Mono muted size={textSize.micro} >
                → {truncateMiddle(transfer.to, 34)}
              </Mono>
            ) : null}
          </View>
          {live && transfer.handle ? (
            <Button
              label="Cancel"
              compact
              onPress={() => {
                void transfer.handle?.cancel();
                cancel(transfer.id, { state: 'cancelled', finishedAt: Date.now() });
              }}
            />
          ) : null}
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
          <Mono muted size={textSize.micro} style={{ flex: 1 }}>
            {live
              ? `${formatBytes(transfer.movedBytes)} / ${formatBytes(transfer.totalBytes)}`
              : transfer.state}
          </Mono>
          <Mono size={textSize.micro} style={{ color: tint, fontWeight: weight.bold }}>
            {`${Math.round(percent)}%`}
          </Mono>
        </View>

        {transfer.error ? (
          <Body style={{ color: theme.signal, fontSize: textSize.caption }}>{transfer.error}</Body>
        ) : null}

        <ProgressRail percent={percent} tone={failed ? 'signal' : done ? 'accent' : 'flow'} />
      </View>
    </GlassPane>
  );
}
