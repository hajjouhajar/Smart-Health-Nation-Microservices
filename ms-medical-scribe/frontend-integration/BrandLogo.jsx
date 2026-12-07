import React from 'react';
import logo from '../../space-selector-ui/src/assets/smart-health-nation-logo.png';

export default function BrandLogo({className = 'scribe-service-logo'}) {
  return <img className={className} src={logo} alt="Maroc Smart Health Nation"/>;
}
