pub fn warm() -> u8 {
    1
}

#[cfg(test)]
mod tests {
    #[test]
    fn warm() {
        assert_eq!(super::warm(), 1);
    }
}
