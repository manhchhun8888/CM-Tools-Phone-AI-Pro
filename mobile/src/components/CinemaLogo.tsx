import React from 'react';
import { Image, Platform, StyleSheet, View } from 'react-native';

interface Props {
  size?: number;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const LOGO_SMALL = require('../../assets/logo-ph-192.png');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const LOGO_LARGE = require('../../assets/logo-ph-512.png');

export const CinemaLogo: React.FC<Props> = ({ size = 96 }) => {
  const src = size <= 64 ? LOGO_SMALL : LOGO_LARGE;

  if (Platform.OS === 'web') {
    const uri = typeof src === 'string' ? src : src?.uri || src?.default || '';
    if (uri) {
      return (
        <View style={[styles.wrap, { width: size, height: size, borderRadius: size / 2 }]}>
          <img
            src={uri}
            alt="CM Tools AI Pro"
            style={{
              width: size,
              height: size,
              borderRadius: '50%',
              objectFit: 'cover',
              display: 'block',
              imageRendering: '-webkit-optimize-contrast',
            }}
          />
        </View>
      );
    }
  }

  return (
    <View style={[styles.wrap, { width: size, height: size, borderRadius: size / 2 }]}>
      <Image
        source={src}
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
        }}
        resizeMode="cover"
      />
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    backgroundColor: 'transparent',
  },
});
