import { countryCodeFromBusinessScopedUserId } from '@/resources/utils/whatsapp-identity';
import { TEN, TWO } from '@/constants/numbers';
import { getPhoneNumberObject } from '@/resources/utils/phone-numbers';
import { type CountryCode } from 'libphonenumber-js';
import { CompositeRateService } from '@/app/rates/RateService';
import FiatRampsRpcService from '@/app/FiatRamp/grpcService/FiatRampsRpcService';
import FiatRampService from '@/app/FiatRamp/FiatRampService';

export const formatNumberAsCurrency = (number: number, currency: string): string => {
    const formatter = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency,
    });

    return formatter.format(defaultAmountFixer(number));
};

export const prettifyNumber = (number: number, maximumFractionDigits = TWO): string => {
    const formatter = new Intl.NumberFormat('en-US', {
        maximumFractionDigits,
    });

    return formatter.format(number);
};

export const fixNumber = (number: number, decimalPlaces: number): number => {
    return Number(number.toFixed(decimalPlaces));
};

export const defaultAmountFixer = (number: number): number => fixNumber(number, TWO);

// Convert a decimal number to a string, ensuring that the radix is 10
export const decimalToString = (number: number): string => {
    return number.toString(TEN);
};

export const getCountryFlagEmoji = (countryCode: string): string => {
    const codePoints = countryCode
        .toUpperCase()
        .split('')
        .map((char) => char.charCodeAt(0) + 127397);

    return String.fromCodePoint(...codePoints);
};

export const getUserCountryCodeFromPhoneNumberOrThrow = (phoneNumber: string) => {
    // Users who have hidden their phone number are addressed by BSUID, whose
    // prefix is the ISO 3166 alpha-2 country code this returns.
    const bsuidCountry = countryCodeFromBusinessScopedUserId(phoneNumber);

    if (bsuidCountry) {
        return bsuidCountry as CountryCode;
    }

    const phoneNumberObj = getPhoneNumberObject(phoneNumber);

    if (!phoneNumberObj?.country) {
        throw new Error('Invalid phone number');
    }

    return phoneNumberObj.country;
};

/**
 * Convert USD amount to specified fiat currency using current exchange rate
 * @param usdAmount - Amount in USD to convert
 * @param fiatCurrency - Target fiat currency code (e.g., 'NGN')
 * @returns Equivalent amount in specified fiat currency
 */
export const convertUsdToFiat = async (
    usdAmount: number,
    fiatCurrency: string
): Promise<number> => {
    if (fiatCurrency.toUpperCase() === 'USD') {
        return usdAmount;
    }
    try {
        const fiatRate = await FiatRampService.getCurrencyRates(fiatCurrency);

        // Use sell rate to convert USD to specified fiat currency
        return usdAmount * fiatRate.sell;
    } catch (error) {
        console.error('Error converting USD to specified fiat currency:', error);
        return usdAmount;
    }
};
